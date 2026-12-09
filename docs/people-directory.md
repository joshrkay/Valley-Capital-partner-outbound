# The people directory

Phase 1 of a feature that organizes how the firm finds the people at a bank who decide on loan sales. This phase is the store and its
readers only: **one document per bank** that lists, for each seat that matters, the people the tool has *already seen* in that seat, with the
page that says so. It uses only data the tool already holds. It calls no model and makes no network request. Code: `src/people.mjs`. Rules:
`people.json` (every value a placeholder) and the seats in `contacts.json`. Commands: `outbound people build|show|reject`. The bank page of the
web app shows it read-only.

## What it is for

Today a person is found only as a by-product of a bank brief or a disclosure sweep. The finding sits in a file the next run overwrites, and
nothing tracks who holds which seat at a bank. The directory keeps them: a principal opens a bank and sees, seat by seat, who the tool has
seen, how well each is sourced, and when it last saw them. Where a seat is empty it says so ("Nobody found yet"), which is a list of what to
look for.

## What a record holds, and why nothing more

Rule B.6.5, item 2 (`docs/listening-sources.md`): the pipeline must not "build a profile of a person by **combining sources** (a job change,
plus an address, plus conference attendance). Keep only what E7 needs: a name, a role at the institution with a source, and a verified
business address." So a directory record holds only:

- the **person key**: the guard's own hash of the name at the bank (`personHashes` in `src/guard.mjs`, the form `person-at|name|institution`,
  with the bank's key as the institution). It is the same hash the suppression list and a deletion request use, so they meet the directory
  with no second scheme. It is never the lookup input, and the same name at another bank is another key. Every comparison of names in
  `src/people.mjs` goes through two helpers (`personKeys`, which gives every key a name may have, and `sameKeys`, which asks whether two
  sets share one), so a change in how the guard folds a name changes the directory with it;
- **how a person is identified**: a record is stored under one key, the guard's newest-form hash (`personHashesStored`), so "Jordán Sámple", "Jordan Sample", "JORDAN SAMPLE", "Sample, Jordan" and "Jordan A. Sample" are one person and "Jordán Sámple" and "Jordín Símple" are two; names in any script get a key. A key or rejected hash written in an older form is still recognised (`personHashes`) when an earlier record or a rejection is looked up, and is rewritten in the new form, but the older forms are lossy and are never used to join two written names;
- the **name** and the **title**, as the best source writes them, and the **seat** (an id from `contacts.json`, or none: "unplaced");
- a **`disagree`** flag, set when the sources name different seats (below);
- the **sources**: for each, the page, its host, its kind, the name and title that page writes and the seat that title places, a quote
  (trimmed to `maxQuoteWords`), the page's date, the date the tool read it, that the quote was checked, where it came from (a brief or a
  sweep) and a reference to the finding or fact; and
- the first and last dates the tool saw them, and the account that holds them (when an account at this bank has this person).

There is no biography, no employment history, no education, no social link, no email address, no phone number, no photo and no notes field.
The business address is not here either: it lives on the account (E7), verified by a principal. Around the people the document holds the bank's
key and name, the **hosts** that made a page the bank's own (hosts only), the build time, the `rejected` list (hashes only) and the hosts the
last build refused (below; hosts and counts, never a name, and never a blocked site).

Where it lives: `people/<bank>.json` in the private data folder, never in this repository, named as the disclosure sweep names its own
(`fdic:12345` is `people/fdic-12345.json`). It is built by code from what is already stored; nothing is typed into it, and nothing in it is
sent anywhere.

## Where the people come from

Only data the tool already holds, and only a source whose quote check passed:

1. **The briefs** of every account at the bank (`research/<account>.json`): a person finding under the `bank.people` question, for each person
   its quote names (the briefer's `entities`, each with the role the source states). A finding the briefer could not check against the page's
   text (`unchecked`) is not used. A finding belongs to the bank only on an **exact** match: its affiliation must be the bank's name, an
   alias or its key (as `matchLender` matches a lender), with no substring and no abbreviation; "Community Bank" and "AC" are not Acme
   Community Bank. A page from the forum event list (`bank.memberships`) counts as an **event** source.
2. **The disclosure sweep** of the bank (`sweeps/<bank>.json`): a `person` fact with a verified quote. The sweep keeps a person only from the
   bank's own site or a filing under a confirmed filer, and ties each source to the right bank (its sourceMatch); the directory keeps that.

Nothing is joined across banks. A principal who wants a person on the account uses the existing `account set-person`; the directory does not
write to an account.

## Sources: a closed list, and the trust order

Which pages count is a **closed list**, not a block list. From most to least trusted (the ranks are in `people.json`):

1. **own_site**: a page on the bank's own site (the host equals, or is a subdomain of, one of the bank's known hosts: the bank record's
   website, the accounts' confirmed domains and the sweep's own-site pages). A host that begins `mail.`, `webmail.`, `intranet.`, `portal.`,
   `login.`, `sso.` or `owa.`, and a path with `/owa`, `/login`, `/signin`, `/sign-in`, `/wp-admin` or `/account`, is refused.
2. **filing**: an sec.gov page under a filer number a principal confirmed for the bank (`sources/edgar/filers.json`). A sec.gov page under any
   other filer is another company's filing and is **refused**, not classed as press.
3. **regulator**: a page on one of the regulator hosts in `people.json` (FDIC, Federal Reserve, OCC, NCUA).
4. **press** and 5. **event** (a speaker list): only a host a principal lists in `people.json` (`pressHosts`, `eventHosts`). **Both lists ship
   empty**, so until a principal lists hosts no press or event page is a source. Events that list attendees or sit behind a login are refused
   when the event list is loaded (`src/events.mjs`) and never get here (B.6.5 item 3).

Whatever the kind, an address is refused when it has a user name, is an IP address, is a punycode host, has a port, is not https, or names a
blocked site anywhere (host, or the path and query, decoded twice): the models.json research list plus a floor in the code that covers LinkedIn,
social sites, redirectors, archives and caches, people-search sites and data brokers. Everything refused is **counted by reason** in the build's
summary, and `outbound people show` lists the hosts refused by the closed lists (not listed, an unconfirmed filer, a webmail page), with counts,
so a principal can see what to add. A stored directory is trusted no further than the rules would trust it now: on every read each source's
address is checked again, and its kind must fit its host (an own-site page only on a host the document lists as the bank's).

A quote or a title that fails the **contact book's personal-life check** (`personalCheck` in `src/contactbook.mjs`, imported, not copied: an email
address, spelled out or not, a phone number with or without separators, a street address, and the terms in `contacts.json` `knowledge.refuse`
for family, health, home, religion and politics) refuses its source whole, and the refusal is counted; the field is never blanked. Text that
writes out LinkedIn or a blocked domain does the same. A title is cut at its first semicolon and kept to twelve words.

The title the directory shows is the **newest dated page's** among the bank's own site, filings and regulators (press and event pages decide
only when there is none of those), and the name is the best source's. Sources only accumulate; a page is kept once per person, with its newest
reading.

## States

A person's state is **computed whenever it is read, never stored** (`personState` in `src/people.mjs`, the one function every reader uses):

- **candidate**: no page of the bank's own site, no confirmed filing and no regulator page (press or event pages only);
- **sourced**: one page of the bank's own site, one confirmed filing or one regulator page;
- **corroborated**: two sources on different **registrable domains** that name the same seat, at least one of them of the bank's own site or a
  confirmed filing, and the sources do not disagree. Two subdomains of the bank (`acmebank.test` and `investor.acmebank.test`) are one source;
- **on an account**: an account at this bank has this person (shown with the evidence state, not instead of it);
- **stale**: the newest page, measured from the page's own date when it has one and else from the day it was read, is more than `refreshDays`
  old (90 as shipped);
- **roles disagree**: the sources name different seats (see below).

A candidate is **shown apart**: under its own heading, never as the person in a seat, and without the LinkedIn link, which is offered only for
sourced or better. A state is a statement about evidence, not about whether to contact someone. Nothing here lifts a guard rule: an address, a
verified role and the guard's checks still come from E7.

## Sources that disagree

Each source carries the seat its own title places. When they differ, the record carries `disagree`, is never corroborated, takes its seat from the
newest dated own-site, filing or regulator page (a press page never overrides the bank's own), and the table shows every title with its page date
and host ("Two roles on file; this may be two people."). The same happens when two people share a name at one bank: the second title is not
lost.

## How a person is placed in a seat

By the title, against the seats in `contacts.json` (the six placeholders a principal reviews). The title is cut into **segments** (at commas,
semicolons, slashes, ampersands, "and" and "now"); a keyword counts only as a whole phrase inside one segment, and the phrase with the most words
wins, so "President, Commercial Lending" is placed in the lending seat. A match is cancelled by a word in `seatMatch.cancelNextTo` right before or
right after the phrase ("Vice President", "CEO-elect", "Head of Lending Operations"); a segment with a word in `seatMatch.cancelInSegment`
("President of the Rotary Club") or in `seatMatch.formerWords` ("Former", "Retired", "past") is placed nowhere, and only that segment
("Formerly CFO, now President" is the President). A title that matches nothing leaves the person **unplaced**: they are listed after the seats,
so nobody the tool saw is hidden. A table of titles with the seat each must get is in `test/people-sources.test.mjs`.

Rebuilding a directory is idempotent. It keeps `firstSeen` and the rejected list, and it never deletes a person only because the latest brief
no longer mentions them: they go stale instead. A person who is suppressed (by name, or because the address on an account that holds them is
suppressed) or rejected by a principal is never written, and a person already in a directory who has since been suppressed is taken out on the
next build. A name for which no key can be made, a name with fewer than two words and a name that mixes scripts inside one word (a Latin name
with one Cyrillic letter) are refused and counted. A directory file that cannot be read stops a build in words rather than being rebuilt
without its rejected list.

## LinkedIn: by hand only

The pipeline never reads LinkedIn. The written rules say a hand-kept signal "holds **no profile URL, no LinkedIn text and no screenshot**"
(`docs/listening-sources.md`, B.1.6), and B.6.5 item 1 forbids scraping or automatically ingesting LinkedIn pages, alert emails or exports.

So a source whose host is LinkedIn, another social site, an archive or redirector, or a people-data broker (above) is refused, even if it sits in
a stored finding, a stored directory or a hand-edited file. A quote or title that writes out such an address, or the word LinkedIn, refuses its
source whole. Nothing the directory stores names LinkedIn.

For a person who is sourced or better, the bank page shows a link, **"Search LinkedIn (opens in your browser; nothing comes back to this
tool)"**: a LinkedIn people-search address built from the name and the bank's name when the page is drawn. A principal opens it in their own
browser, as they may. The tool never requests it, never stores it and never records a click; it opens in a new tab with `rel="noreferrer
noopener"`. Anything a principal learns there reaches the tool only the way a signal does: a public, non-LinkedIn source for the same fact,
found first (B.1.6 item 6).

## Forget

A deletion request (`outbound account forget-person`, `src/forget.mjs`) covers `people/`, and **can never be blocked by it**:

- **At the person's own bank** (the account's, and any bank the account's institution matches) their record, its sources and their key on the
  rejected list are removed. A source whose name, title, quote or address mentions them goes **whole**, and so does a record whose name is theirs
  in any written form (the reversed "Last, First", a hyphenated surname) or that is left with no source: nothing is half redacted, and no people
  document ever contains "[removed]". A person who loses a source is derived again from the sources left.
- **At every other bank** only contact details are looked for. No record is removed and no rejected list is touched, because a name there may be
  someone else and a principal's rejection there must stand. A record there with the same name key is **reported** (`peopleReview`, and one plain
  line on the command line) for a principal to look at, because it may be the same person.
- A directory file that cannot be read is replaced by an empty one carrying a `damaged` date, and the result names the file. `people.json` is
  read only when a directory exists, and built-in defaults stand in if it is broken.
- The deletion's suppression entry (hashes only, at the bank's names and key) stops a later build from writing them again, whether a brief or
  a sweep still names them or not. The build also refuses any source whose text names a suppressed person.

The same name at another bank is another key, so a later build at that bank can write that bank's own person of that name if its brief still
names them; a name is never joined across banks.

## What stays private

No model-facing action loads `people/`: not research, the drafter, approval, call prep, call notes, the call extract, the call desk, the
sweep, the triage or scoring (`test/people-handoff.test.mjs` walks every entry of `LOADS`). Building loads the accounts, the suppression
list, the bank list, the confirmed filers and the aliases, and for one bank its sweep and the briefs of the accounts there (narrowed to one
document each when the account ids are known). It cannot narrow the three single bank-list documents, nor `accounts/` itself; it loads no
`loans/`, `sba504/`, `contactbook/`, `network/`, `routes/` or `calls/`. Showing loads one document. Like the other private stores, the
directory is for principals' own reading and is never put in a message.

**What a copy of the file reveals.** The person keys and the rejected list are hashes made with a constant that is in this public repository
(`src/guard.mjs`). Someone who has a copy of the file can therefore confirm a guessed name against a key or a rejected entry. The suppression list
has the same property, by design. The names are in the file in plain text anyway, so the hash adds nothing to its exposure, but it is not a
secret and the file must stay in the private data folder.

## Commands

```
outbound people build --bank KEY | --all      build one bank's directory (fdic:<CERT>), or every bank that has an account
outbound people show --bank KEY [--quotes]    the seats, their people, state, each source's host and date, and the refused hosts
outbound people reject --bank KEY --person KEY --by NAME     the record goes; later builds never propose them again
```

## What later phases add (not built)

- a **finder job** that looks for the people of an empty seat, restricted to an approved list of sites, with the same quote check;
- **confirming a directory person onto an account** (today a principal uses `account set-person`);
- **weekly rechecks** of the pages a person was seen on;
- **change events**: someone leaves a seat, a new name appears, a title changes, for the triage.

Each will need its own load list, hand-off test and forget coverage before it ships.

## Decisions for a principal or counsel

1. The placeholders in `people.json`: how long before a person is stale (90 days), the quote length (40 words), the trust order, and the words that
   place and cancel a seat. Whether a regulator's page should be enough to call a person **sourced** (as shipped it is).
2. **Which press and event hosts to list** (`pressHosts`, `eventHosts`, shipped empty), after reading `outbound people show`'s list of refused
   hosts. A press page is a page the bank did not publish itself.
3. The seat keywords in `contacts.json` (shared with the contact book's seats).
4. Counsel: does a directory of named people at banks, built from public pages and kept in the private data folder, fit the firm's CCPA reading
   (B.6.5, open question 25)? In particular whether a name and title stored from a **press** or **event** page needs a notice or a shorter life
   than one from the bank's own site.
5. Counsel: an **event** (speaker list) source, together with the first-seen and last-seen dates, comes close to the "conference attendance"
   example in B.6.5 item 2 of what a profile built by combining sources looks like. That is why event hosts ship empty. A speaker list is not an
   attendee list, but whether it can be kept on a person's record is a decision for counsel.
6. Counsel and a principal: the LinkedIn search link. It builds no data and the tool never contacts LinkedIn, but it hands a person's name and the
   bank's name to LinkedIn through the principal's browser. The link can be switched off by removing it from the page.
7. Whether a person once seen should expire from the directory (as a contact book item does) rather than only go stale.
