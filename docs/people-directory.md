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
  with no second scheme. It is never the lookup input, and the same name at another bank is another key;
- the **name** and the **title**, as the best source writes them;
- the **seat** (an id from `contacts.json`, or none: "unplaced");
- the **sources**: for each, the page, its host, its kind, the name and title that page writes, a quote (trimmed to `maxQuoteWords`), the
  page's date, the date the tool read it, that the quote was checked, where it came from (a brief or a sweep) and a reference to the finding
  or fact; and
- the first and last dates the tool saw them, and the account that holds them (when an account at this bank has this person).

There is no biography, no employment history, no education, no social link, no email address, no phone number, no photo and no notes field.
A quote or a title that carries an email address or a phone number is stored without it. The business address is not here either: it lives
on the account (E7), verified by a principal. The directory's second list, `rejected`, holds hashes only.

Where it lives: `people/<bank>.json` in the private data folder, never in this repository, named as the disclosure sweep names its own
(`fdic:12345` is `people/fdic-12345.json`). It is built by code from what is already stored; nothing is typed into it, and nothing in it is
sent anywhere.

## Where the people come from

Only data the tool already holds, and only a source whose quote check passed:

1. **The briefs** of every account at the bank (`research/<account>.json`): a person finding under the `bank.people` question, for each person
   its quote names (the briefer's `entities`, each with the role the source states). A finding the briefer could not check against the page's
   text (`unchecked`) is not used. A person whose quote says they work for another firm is not this bank's. A page that came from the forum
   event list (`bank.memberships`) counts as an **event** source.
2. **The disclosure sweep** of the bank (`sweeps/<bank>.json`): a `person` fact with a verified quote. The sweep keeps a person only from the
   bank's own site or a filing under a confirmed filer, and ties each source to the right bank (its sourceMatch); the directory keeps that.

Nothing is joined across banks. A principal who wants a person on the account uses the existing `account set-person`; the directory does not
write to an account.

## Sources and their trust order

A source's kind comes from its host. The bank's own hosts come from the bank record (the FDIC list's website), the accounts' confirmed
domains and the sweep's own-site pages. From most to least trusted (the ranks are in `people.json`):

1. **own_site**: a page on the bank's own site (the host equals, or is a subdomain of, one of the bank's known hosts).
2. **filing**: an sec.gov page under a filer number a principal confirmed for the bank (`sources/edgar/filers.json`). Any other sec.gov page
   is another company's filing and is only press.
3. **regulator**: a page on one of the regulator hosts in `people.json` (FDIC, Federal Reserve, OCC, NCUA).
4. **press**: any other page.
5. **event**: a page from the forum event list (a speaker list). Events that list attendees or sit behind a login are refused when the list is
   loaded (`src/events.mjs`), so they never get here (B.6.5 item 3).

The title the directory shows is the best source's: the most trusted kind, then the newest page. Sources only accumulate; a page is kept once
per person, with its newest reading.

## States

A person's state is **computed whenever it is read, never stored** (`personState` in `src/people.mjs`, the one function every reader uses):

- **candidate**: no page of the bank's own site and no confirmed filing yet (press, a regulator's page or an event page only);
- **sourced**: one page of the bank's own site or one confirmed filing;
- **corroborated**: two sources on different hosts, at least one of them of the bank's own site or a confirmed filing;
- **on an account**: an account at this bank has this person (it is shown with the evidence state, not instead of it);
- **stale**: not seen again within `refreshDays` (90 as shipped). "Seen" is the date of the newest source, which is the date of the brief or
  sweep that read it.

A state is a statement about evidence, not about whether to contact someone. Nothing here lifts a guard rule: an address, a verified role
and the guard's checks still come from E7.

## How a person is placed in a seat

By the title, against the seats in `contacts.json` (the six placeholders a principal reviews): a keyword counts only as a whole word or
phrase, case ignored, and the keyword with the most words wins, so "President, Commercial Lending" is placed in the lending seat, not the
president's. A keyword that stands right after a word in `seatMatch.notAfter` does not count ("Vice President" is not "President"), and a
title with a word in `seatMatch.unplaceIf` ("Former President", "Retired") is placed nowhere. A title that matches nothing leaves the person
**unplaced**: they are listed after the seats, so nobody the tool saw is hidden.

Rebuilding a directory is idempotent. It keeps `firstSeen` and the rejected list, and it never deletes a person only because the latest brief
no longer mentions them: they go stale instead. A person who is suppressed, or rejected by a principal, is never written, and a person already
in a directory who has since been suppressed is taken out on the next build.

## LinkedIn: by hand only

The pipeline never reads LinkedIn. The written rules say a hand-kept signal "holds **no profile URL, no LinkedIn text and no screenshot**"
(`docs/listening-sources.md`, B.1.6), and B.6.5 item 1 forbids scraping or automatically ingesting LinkedIn pages, alert emails or exports.

So a source whose host is LinkedIn, another social site or a people-data broker (`models.json` `research.fetchBlockedDomains`, with a floor
for LinkedIn in the code) is refused, even if it sits in a stored finding, a stored directory or a hand-edited file. A quote or title that
writes out such an address is refused whole. Nothing the directory stores names LinkedIn.

For a person who has at least one public source, the bank page shows a link, **"Search LinkedIn (opens in your browser; nothing comes back to
this tool)"**: a LinkedIn people-search address built from the name and the bank's name when the page is drawn. A principal opens it in their
own browser, as they may. The tool never requests it, never stores it and never records a click; it opens in a new tab with
`rel="noreferrer noopener"`. Anything a principal learns there reaches the tool only the way a signal does: a public, non-LinkedIn source for
the same fact, found first (B.1.6 item 6).

## Forget

A deletion request (`outbound account forget-person`, `src/forget.mjs`) covers `people/`:

- the record whose key is their hash at that bank is removed from **every bank's directory**, and the hash is removed from every rejected
  list, so the directory holds no list a later build could use to bring them back;
- a source whose page address names them is dropped (a person left with no source goes with it); everything else is redacted as the other
  stores are, strongly at their own bank (their full name) and for contact details only at another bank;
- the deletion's suppression entry (hashes only, at the bank's names and key) stops a later build from writing them again, whether a brief or
  a sweep still names them or not. The build also refuses any source whose text names a suppressed person.

The same name at another bank is another key, so a later build at that bank can write that bank's own person of that name if its brief still
names them; the deletion cleans their record there, but a name is never joined across banks.

## What stays private

No model-facing action loads `people/`: not research, the drafter, approval, call prep, call notes, the call extract, the call desk, the
sweep, the triage or scoring (`test/people-handoff.test.mjs` walks every entry of `LOADS`). Building loads the accounts, the suppression
list, the bank list, the confirmed filers and the aliases, and for one bank its sweep and the briefs of the accounts there (narrowed to one
document each when the account ids are known). It cannot narrow the three single bank-list documents, nor `accounts/` itself; it loads no
`loans/`, `sba504/`, `contactbook/`, `network/`, `routes/` or `calls/`. Showing loads one document. Like the other private stores, the
directory is for principals' own reading and is never put in a message.

## Commands

```
outbound people build --bank KEY | --all      build one bank's directory (fdic:<CERT>), or every bank that has an account
outbound people show --bank KEY [--quotes]    the seats, their people, state, and each source's host and date
outbound people reject --bank KEY --person KEY --by NAME     the record goes; later builds never propose them again
```

## What later phases add (not built)

- a **finder job** that looks for the people of an empty seat, restricted to an approved list of sites, with the same quote check;
- **confirming a directory person onto an account** (today a principal uses `account set-person`);
- **weekly rechecks** of the pages a person was seen on;
- **change events**: someone leaves a seat, a new name appears, a title changes, for the triage.

Each will need its own load list, hand-off test and forget coverage before it ships.

## Decisions for a principal or counsel

1. The placeholders in `people.json`: how long before a person is stale (90 days), the quote length (40 words), and the trust order. Whether
   a regulator's page should be enough to call a person **sourced** (as shipped it is not).
2. The seat keywords in `contacts.json` and the notAfter and unplaceIf words in `people.json` (shared with the contact book's seats).
3. Counsel: does a directory of named people at banks, built from public pages and kept in the private data folder, fit the firm's CCPA
   reading (B.6.5, open question 25)? In particular whether a name and title stored from a **press** or **event** page, which the bank did
   not publish itself, needs a notice or a shorter life than one from the bank's own site.
4. Counsel and a principal: the LinkedIn search link. It builds no data and the tool never contacts LinkedIn, but it hands a person's name and
   the bank's name to LinkedIn through the principal's browser. The link can be switched off by removing it from the page.
5. Whether a person once seen should expire from the directory (as a contact book item does) rather than only go stale.
