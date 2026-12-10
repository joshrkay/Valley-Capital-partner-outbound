// The "People at this bank" card on a bank's page (docs/people-directory.md), kept pure so it can be tested without a server. It takes the
// seat table the engine builds (src/people.mjs seatTableFrom) and turns it into rows and sentences: it picks and formats only. Every name,
// title, state, source and date shown is one the engine stored or computed; nothing here adds a fact, a state or a link of its own, except
// the words around them. Nothing here fetches anything, and nothing on the card writes anything.
import { longDate } from './loans-view.mjs';

export const PEOPLE_CONTEXT = 'Internal: for the firm\'s principals only. Names, titles and the pages that say so, read earlier by this tool. Never sent to anyone and never given to a model.';
export const SUPPRESSION_LINE = 'The suppression list could not be read, so nobody is shown: a suppressed person must never appear. The list is the file suppression.json.';
export const DAMAGED_LINE = 'The directory file for this bank could not be read, so nobody is shown. Move it aside, or restore it, and build it again from the command line.';
export const NOBODY = 'Nobody found yet';
export const LINKEDIN_LABEL = 'Search LinkedIn (opens in your browser; nothing comes back to this tool)';
export const NOT_BUILT = 'No directory has been built for this bank yet. Build it from the command line: outbound people build --bank';
const LINKEDIN_PREFIX = 'https://www.linkedin.com/search/results/people/?keywords=';

const BADGE_WORDS = Object.freeze({ candidate: 'Candidate', sourced: 'Sourced', corroborated: 'Corroborated', 'on an account': 'On an account', disagree: 'Roles disagree', stale: 'Stale' });
const BADGE_HELP = Object.freeze({
  candidate: 'Seen only on a press or event page, not yet on the bank\'s own site, in a confirmed filing or on a regulator\'s page. Shown apart, never as the holder of a seat.',
  sourced: 'Seen on the bank\'s own site, in a confirmed filing or on a regulator\'s page.',
  corroborated: 'Seen in two kinds of source that place the person in the same seat, one of them the bank\'s own site or a confirmed filing.',
  'on an account': 'An account at this bank has this person.',
  disagree: 'The sources name different roles.',
  stale: 'Not seen again recently. Check the page before relying on it.',
});
// A plain-word phrase for EVERY refusal code the engine can store (test/people-round5.test.mjs checks the list against the engine's), and a plain fallback:
// no raw code ever reaches the page.
export const REFUSED_WORDS = Object.freeze({
  unlisted: 'press or event pages on hosts nobody listed', filerNotConfirmed: 'filings under filers nobody confirmed', signin: 'sign-in, members-only or attendee pages', blockedHost: 'pages on blocked sites', blockedInPath: 'addresses that name a blocked site',
  embedded: 'addresses that wrap another address', undecodable: 'addresses encoded too many times', userinfo: 'addresses with a user name in them', ipHost: 'addresses that are numbers', punycode: 'look-alike hosts', port: 'addresses with a port',
  notHttps: 'addresses that are not https', unreadable: 'addresses that could not be read', notThisBank: 'findings that name another firm', noName: 'names of fewer than two words', noKey: 'names no key could be made for', name: 'names that are not just a name',
  mixedScript: 'names that mix alphabets inside a word', unchecked: 'quotes that were not checked', personal: 'titles with personal details', title: 'titles that are not job titles', departed: 'titles or names of people who have left',
  blockedText: 'texts that name a blocked site', address: 'page addresses with personal wording', suppressed: 'suppressed people', rejected: 'rejected people',
});
const KIND_WORDS = Object.freeze({ own_site: 'the bank\'s own site', filing: 'a filing', regulator: 'a regulator\'s page', press: 'a press article or another page', event: 'an event page' });

// A page address worth linking: https or http only, so a stored value can never become a script or a data link.
export const safeHref = (u) => { try { const x = new URL(String(u ?? '').trim()); return ['https:', 'http:'].includes(x.protocol) && !x.username && !x.password ? x.href : null; } catch { return null; } };

// The link a principal opens in their own browser: only the engine's own LinkedIn people-search address, or nothing.
export function linkedInLink(url) {
  const u = String(url ?? '');
  if (!u.startsWith(LINKEDIN_PREFIX) || !safeHref(u)) return null;
  return { href: u, label: LINKEDIN_LABEL, target: '_blank', rel: 'noreferrer noopener' };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const list = (items) => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

// "3 sources: the bank's own site and a press article or another page"
export function sourceLine(h) {
  const kinds = (h.kinds ?? []).map((k) => KIND_WORDS[k] ?? k);
  return `${plural(h.sourceCount ?? (h.sources ?? []).length, 'source', 'sources')}${kinds.length ? `: ${list(kinds)}` : ''}`;
}

export function holderView(h) {
  return {
    key: h.key,
    name: h.name,
    title: h.title || 'No title given',
    titleKnown: !!h.title,
    badges: (h.badges ?? []).map((id) => ({ id, label: BADGE_WORDS[id] ?? id, help: BADGE_HELP[id] ?? '' })),
    state: h.state,
    seatLabel: h.seatLabel || '',
    marker: h.marker || '',
    multiSeatNote: h.multiSeatNote || '',
    sameAs: (h.sameAs ?? []).map((n) => `may be the same person as ${n}`),
    disagreeNote: h.disagreeNote || '',
    titles: (h.titles ?? []).map((t) => `${t.title} (${t.pageDate ? `page dated ${t.pageDate}` : 'page undated'}, ${t.host})`),
    sourceLine: sourceLine(h),
    sources: (h.sources ?? []).map((s) => ({ href: safeHref(s.url), host: s.host, kind: KIND_WORDS[s.kind] ?? s.kind, kindLabel: s.kindLabel ?? '', date: s.pageDate ? `page dated ${s.pageDate}` : 'page undated' })).filter((s) => s.href),
    lastSeen: h.lastSeen ? `Last seen ${longDate(h.lastSeen) || h.lastSeen}` : 'Last seen on an unknown date',
    linkedIn: h.sourceCount > 0 ? linkedInLink(h.linkedInUrl) : null,
  };
}

// The card, or null when there is no table (the page could not read it). One row per seat, the empty ones saying so, then the people the
// tool saw whose title matches no seat.
export function peopleCard(table) {
  if (!table || !Array.isArray(table.seats)) return null;
  // A suppression list that could not be read, or a directory that could not be read: nobody is shown, and the card says so.
  const blocked = table.suppressionUnreadable ? SUPPRESSION_LINE : table.damaged ? DAMAGED_LINE : table.damagedOn ? `The directory for this bank could not be read on ${table.damagedOn} and was emptied during a deletion request. Build it again from the command line.` : '';
  const rows = blocked ? [] : table.seats.map((s) => ({ id: s.id, label: s.label, empty: !s.holders.length, nobody: s.note || NOBODY, holders: s.holders.map(holderView) }));
  if (blocked) { table = { ...table, unplaced: [], candidates: [] }; }
  const found = rows.reduce((n, r) => n + r.holders.length, 0) + (table.unplaced ?? []).length + (table.candidates ?? []).length;
  const refused = Object.entries(table.refused ?? {}).filter(([, n]) => Number.isInteger(n) && n > 0).map(([reason, n]) => `${n} ${REFUSED_WORDS[reason] ?? 'pages refused for another reason'}`);
  return {
    title: 'People at this bank',
    blocked,
    built: !!table.built,
    context: PEOPLE_CONTEXT,
    rows,
    unplaced: (table.unplaced ?? []).map(holderView),
    unplacedNote: 'Seen at this bank, but the title equals none of the forms listed for a seat.',
    candidates: (table.candidates ?? []).map(holderView),
    candidatesNote: 'Seen only on a press or event page, so not shown as the person in a seat. Read the page before relying on the name.',
    refusedLine: refused.length ? `Refused at the last build (counts only): ${refused.join('; ')}.` : '',
    skippedLine: table.skipped ? `${table.skipped} record${table.skipped === 1 ? '' : 's'} in the directory file ${table.skipped === 1 ? 'was' : 'were'} skipped because the key or the name is missing or bad: the seats may be incomplete. Build the directory again.` : '',
    hiddenLine: table.hidden ? `${table.hidden} person${table.hidden === 1 ? '' : 's'} or page${table.hidden === 1 ? '' : 's'} hidden: on the suppression list.` : '',
    count: found,
    legend: Object.keys(BADGE_WORDS).map((id) => ({ id, label: BADGE_WORDS[id], help: BADGE_HELP[id] })),
    builtLine: table.built ? `Directory built ${longDate(String(table.builtAt ?? '').slice(0, 10)) || 'on an unknown date'}.` : `${NOT_BUILT} ${table.institutionKey ?? 'fdic:12345'}`,
  };
}
