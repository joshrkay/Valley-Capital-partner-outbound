// The "People at this bank" card on a bank's page (docs/people-directory.md), kept pure so it can be tested without a server. It takes the
// seat table the engine builds (src/people.mjs seatTableFrom) and turns it into rows and sentences: it picks and formats only. Every name,
// title, state, source and date shown is one the engine stored or computed; nothing here adds a fact, a state or a link of its own, except
// the words around them. Nothing here fetches anything, and nothing on the card writes anything.
import { longDate } from './loans-view.mjs';

export const PEOPLE_CONTEXT = 'Internal: for the firm\'s principals only. Names, titles and the pages that say so, read earlier by this tool. Never sent to anyone and never given to a model.';
export const NOBODY = 'Nobody found yet';
export const LINKEDIN_LABEL = 'Search LinkedIn (opens in your browser; nothing comes back to this tool)';
export const NOT_BUILT = 'No directory has been built for this bank yet. Build it from the command line: outbound people build --bank';
const LINKEDIN_PREFIX = 'https://www.linkedin.com/search/results/people/?keywords=';

const BADGE_WORDS = Object.freeze({ candidate: 'Candidate', sourced: 'Sourced', corroborated: 'Corroborated', 'on an account': 'On an account', disagree: 'Roles disagree', stale: 'Stale' });
const BADGE_HELP = Object.freeze({
  candidate: 'Seen only on a press or event page, not yet on the bank\'s own site, in a confirmed filing or on a regulator\'s page. Shown apart, never as the holder of a seat.',
  sourced: 'Seen on the bank\'s own site, in a confirmed filing or on a regulator\'s page.',
  corroborated: 'Seen on two different sites that name the same seat, one of them the bank\'s own or a confirmed filing.',
  'on an account': 'An account at this bank has this person.',
  disagree: 'The pages name different roles. This may be two people with one name.',
  stale: 'Not seen again recently. Check the page before relying on it.',
});
const REFUSED_WORDS = Object.freeze({ unlisted: 'press or event pages on hosts nobody listed', filerNotConfirmed: 'filings under filers nobody confirmed', signin: 'sign-in or private pages', blockedHost: 'pages on blocked sites', blockedInPath: 'addresses that name a blocked site', embedded: 'addresses that wrap another address',
  personal: 'titles with personal details', title: 'titles that are not job titles', departed: 'titles of people who have left', notThisBank: 'findings that name another firm', suppressed: 'suppressed people', rejected: 'rejected people' });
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
  const rows = table.seats.map((s) => ({ id: s.id, label: s.label, empty: !s.holders.length, nobody: NOBODY, holders: s.holders.map(holderView) }));
  const found = rows.reduce((n, r) => n + r.holders.length, 0) + (table.unplaced ?? []).length + (table.candidates ?? []).length;
  const refused = Object.entries(table.refused ?? {}).filter(([, n]) => Number.isInteger(n) && n > 0).map(([reason, n]) => `${n} ${REFUSED_WORDS[reason] ?? reason}`);
  return {
    title: 'People at this bank',
    built: !!table.built,
    context: PEOPLE_CONTEXT,
    rows,
    unplaced: (table.unplaced ?? []).map(holderView),
    unplacedNote: 'Seen at this bank, but the title equals none of the forms listed for a seat.',
    candidates: (table.candidates ?? []).map(holderView),
    candidatesNote: 'Seen only on a press or event page, so not shown as the person in a seat. Read the page before relying on the name.',
    refusedLine: refused.length ? `Refused at the last build (counts only): ${refused.join('; ')}.` : '',
    hiddenLine: table.hidden ? `${table.hidden} person${table.hidden === 1 ? '' : 's'} or page${table.hidden === 1 ? '' : 's'} hidden: on the suppression list.` : '',
    count: found,
    legend: Object.keys(BADGE_WORDS).map((id) => ({ id, label: BADGE_WORDS[id], help: BADGE_HELP[id] })),
    builtLine: table.built ? `Directory built ${longDate(String(table.builtAt ?? '').slice(0, 10)) || 'on an unknown date'}.` : `${NOT_BUILT} ${table.institutionKey ?? 'fdic:12345'}`,
  };
}
