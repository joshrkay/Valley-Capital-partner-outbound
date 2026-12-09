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

## What is stored, and why nothing more

Rule B.6.5, item 2 (`docs/listening-sources.md`): the pipeline must not "build a profile of a person by **combining sources** (a job change,
plus an address, plus conference attendance). Keep only what E7 needs: a name, a role at the institution with a source, and a verified
business address." So the directory stores less, not more:

- a **person record**: the key, the name, the title (as the best source writes it, once it passes the title rules below), the seat or seats, a
  `disagree` flag, the first and last dates the tool saw them, and the account that holds them (when an account at this bank has this person);
- for each **source**: the page address, its host and kind, the name and the title that page writes, the seat that title places, the page's date,
  the date the tool read it, that the quote was checked, where it came from (a brief or a sweep) and a reference (`ref`) to the finding or fact.

**No quote is stored.** It stays where it already lives, in the research finding or sweep fact the `ref` points to. There is no biography,
history, education, social link, address, number, photo or notes field. The business address is not here either: it lives on the account (E7).
**No refused host is stored.** The document keeps counts by reason (`refused`), never a host: `outbound people build` shows the hosts the closed
lists refused once, to the person running it, so a principal can decide what to list. Around the people the document holds the bank's key and
name, the hosts that made a page the bank's own (hosts only), the build time and the `rejected` list (hashes only). A `quote` or `refusedHosts`
in an older document is dropped on read.

Where it lives: `people/<bank>.json` in the private data folder, never in this repository, named as the disclosure sweep names its own
(`fdic:12345` is `people/fdic-12345.json`). It is built by code from what is already stored; nothing is typed into it, and nothing in it is
sent anywhere.

## How a person is identified

A record is stored under a **strict key**: the guard's hash scheme (`src/guard.mjs`) over a strict form built in `src/people.mjs` from the guard's
folded words. Honorifics (Mr, Dr, ...) and initials are dropped, an apostrophe between letters is kept inside the word (O'Sample is `osample`), a
generational suffix is kept (Jr., II, ...), and the remaining words are **sorted**, so "Sample, Jordan" and "Jordan Sample" are one record whatever
the guard does with a comma or with word order. Two written names are one record only when their strict keys are equal: "Jordán Sámple",
"JORDAN SAMPLE", "Sample, Jordan" and "Dr. Jordan A. Sample" are one person; "Jordan O'Sample", "Jordan D'Sample", "Jordan Sample II",
"Jordan Sample Jr." and "Jordan Sample MBA" are five. A trailing credential is **not** dropped by the directory. Names in any script get a key; a
name that mixes scripts inside one word is refused.

**Suppression, rejection and deletion use the guard's generous forms and fail towards removing.** Rejecting or forgetting "Jordan Sample II" also
removes "Jordan Sample Jr." (and "Jordan O'Sample") at that bank, **on purpose**: a wrong removal costs a rebuild, a wrong keeping costs a
person's privacy. The rejected list stores the record's key and every key the guard gives for the name (there may be more than one). A key written in an older form is still recognised when an earlier
record or a rejection is looked up.

## Where the people come from

Only data the tool already holds, and only a source whose quote check passed:

1. **The briefs** of every account at the bank (`research/<account>.json`): a person finding under the `bank.people` question, for each person
   its quote names (the briefer's `entities`, each with the role the source states). A finding belongs to the bank only on an **exact** match
   of its affiliation (the bank's name, an alias or its key); "Community Bank" and "AC" are not Acme Community Bank. A page from the forum event
   list (`bank.memberships`) counts as an **event** source.
2. **The disclosure sweep** of the bank (`sweeps/<bank>.json`): a `person` fact with a verified quote.

Nothing is joined across banks. A principal who wants a person on the account uses the existing `account set-person`.

## Sources: a closed list, and the trust order

1. **own_site**: a page on the bank's own site (the host equals, or is a subdomain of, one of the bank's known hosts).
2. **filing**: an sec.gov page under a filer number a principal confirmed for the bank; any other sec.gov page is **refused**.
3. **regulator**: a page on one of the regulator hosts in `people.json`.
4. **press** and 5. **event**: only a host a principal lists in `people.json` (`pressHosts`, `eventHosts`). **Both lists ship empty.**

Whatever the kind, an address is **refused** when it: has a user name, is an IP address, is a punycode host, has a port, is not https; names a
blocked site anywhere (models.json research list plus a floor in the code: LinkedIn, social sites, redirectors, archives, people-search sites,
data brokers); is still changing after five rounds of percent-decoding; **holds another address** in its path or in any query value ("://", `www.`,
a host-like token ending in a common suffix, encoded or in base64); or is a **sign-in or private area**: a host label or a whole path segment (a
file extension allowed) that is `login`, `signin`, `auth`, `sso`, `oauth`, `owa`, `webmail`, `mail` with digits, `intranet`, `portal`,
`employees`, `staff`, `secure`, `account(s)`, `online-banking`, `wp-admin`, `wp-login` and the rest of `signInWords`, or a file name starting with
`login`. `/about/leadership` and `/about/our-staff` pass; `/staff/` does not. A stored directory is checked again on every read (address, kind,
sign-in, title) and trusted no further than the rules would trust it now.

## Titles

A title is stored only when it is a bank's job title, as the source writes it. It is cut at the first semicolon, " since ", " from ", " effective "
or the first digit. A **departure word** in it or in the part cut off (`until`, `through`, `former`, `retired`, `emeritus`, `emerita`, `ex`,
`previously`, `past`, `outgoing`, ...; `titleRules` in `people.json`) refuses the source as **departed**: the directory lists people in a seat
now. It may use letters, spaces and `. , & / - ' ( )` only, at most 12 words; it must pass the contact book's personal-life check
(`personalCheck`; the people build has no confirm path, so every `ok:false` is a refusal, `test/people-sources.test.mjs`); and every word must be in
the contact book's closed job-title vocabulary (`titleProblem`, `contacts.json` `knowledge.titleWords`). "Treasurer of the Anytown Little League",
"devoted father of three" and "SBA Loan Processor" are refused, and the source is not stored. Each refusal is counted by reason.

## Seats

A person is placed only when the title, after case and spacing and a **rank prefix** (executive vice president, senior vice president, vice
president, evp, svp, vp, first vice president, group), **equals** one of the forms listed for a seat in `people.json` `seatTitles` (placeholders
marked `[CONFIRM]`; the seats are `contacts.json`'s). A title of two parts joined by "and" or "&" is placed when each part equals a form, in each
seat it names. "Regional President", "Assistant to the President" and "Senior Credit Analyst, Special Assets Group" equal no form: they are shown
under **"Not placed in a seat"**, never as a holder. Placement is recomputed on every read.

## States

Computed whenever a record is read, never stored (`personState`):

- **candidate**: no page of the bank's own site, no confirmed filing and no regulator page;
- **sourced**: one of those;
- **corroborated**: two sources of different **kinds** that name the same seat, one of them the bank's own site or a confirmed filing, and the
  sources do not disagree. Two own-site pages, on one domain or two, are one voice;
- **on an account**: an account at this bank has this person;
- **stale**: the newest page is more than `refreshDays` old. A dated page is as old as its date (a date in the future is no date). An undated page
  of the bank's own site with a checked quote is as fresh as its latest read. Any other undated page is as old as the first time the person was
  seen;
- **roles disagree**: the sources name different seats. The record then takes its seat from the newest dated own-site, filing or regulator page
  (press never overrides), and the table shows every title with its page date and host.

A candidate is **shown apart**, under its own heading, never as the person in a seat, and with no LinkedIn link. Nothing here lifts a guard rule.

## Suppression on read

A person suppressed after the last build is hidden on read: `outbound people show` and the web card drop any person, and any source, that the
suppression list covers (the guard's generous check, with the bank's names and key), and count them ("1 person or page hidden"), never naming
them. `LOADS.peopleShow` is therefore the directory and `suppression.json`. A person is also never written by a build when the address on an
account that holds them is suppressed. Rebuilding is idempotent, keeps `firstSeen` and the rejected list, and never deletes a person only
because the latest brief no longer mentions them: they go stale instead.

## LinkedIn: by hand only

The pipeline never reads LinkedIn. The written rules say a hand-kept signal "holds **no profile URL, no LinkedIn text and no screenshot**"
(`docs/listening-sources.md`, B.1.6), and B.6.5 item 1 forbids scraping or automatically ingesting LinkedIn pages, alert emails or exports. A source
on LinkedIn, another social site, an archive or redirector or a data broker is refused, even in a stored finding or a stored directory; text that
writes out LinkedIn refuses its source. Nothing the directory stores names LinkedIn.

For a person who is sourced or better, the bank page shows a link, **"Search LinkedIn (opens in your browser; nothing comes back to this
tool)"**, built from the name and the bank's name when the page is drawn. The tool never requests it, never stores it and never records a click; it
opens in a new tab with `rel="noreferrer noopener"`. Anything learned there reaches the tool only the way a signal does: a public, non-LinkedIn
source for the same fact, found first (B.1.6 item 6).

## Forget

A deletion request (`outbound account forget-person`, `src/forget.mjs`) covers `people/`, and **can never be blocked by it**:

- **At the person's own bank** (the same test the sweep uses: the institution key, a name match, or an old certificate in
  `candidates/aliases.json`) their record, its sources and their keys on the rejected list go, in every form the guard reads as that name. A
  source whose name, title or address mentions them goes whole; nothing is half redacted and no people document contains "[removed]".
- **At every other bank** only contact details are looked for. No record is removed and no rejected list is touched, because a name there may be
  someone else. A record there with the same name key is **reported** (`peopleReview`, bank keys only, and one plain line on the command line).
- **A document that cannot be read**: another bank's is never rewritten (it is skipped and named in `peopleDamaged`). At the own bank it is replaced
  by an empty one that carries over the `rejected` list when that is readable, and no copy of the bad file is kept (it may hold the forgotten
  person). `people.json` is read only when a directory exists, and built-in defaults stand in if it is broken.
- `outbound people build` refuses to overwrite a file it cannot read, naming it, so a readable `rejected` list is never lost by a build.
- The deletion's suppression entry stops a later build from writing them again.

## What stays private

No model-facing action loads `people/` (`test/people-handoff.test.mjs` walks every entry of `LOADS`). Building loads the accounts, the suppression
list, the bank list, the confirmed filers and the aliases, and for one bank its sweep and the briefs of the accounts there. Showing loads one
document and the suppression list. It loads no `loans/`, `sba504/`, `contactbook/`, `network/`, `routes/` or `calls/`.

**What a copy of the file reveals.** The person keys and the rejected list are hashes made with a constant that is in this public repository
(`src/guard.mjs`). Someone who has a copy of the file can confirm a guessed name against a key or a rejected entry. The suppression list has the
same property, by design. The names are in the file in plain text anyway, so the hash adds nothing to its exposure, but the file must stay in the
private data folder.

## Commands

```
outbound people build --bank KEY | --all      build one bank's directory (fdic:<CERT>), or every bank that has an account
outbound people show --bank KEY               the seats, their people, state, each source's host and date, refusals by count
outbound people reject --bank KEY --person KEY --by NAME     the record goes; later builds never propose them again
```

## Known limits

- A misspelling ("Jordan Sammple") is another name, to the guard and here; a suppressed name does not catch it.
- A person's surname alone in a page address (`/news/sample`) is not read as the person.
- The host-like test on a path segment or query value refuses a segment such as `acme.com` or `report.io` that is a file or page name ending in a
  common suffix: a false positive, accepted.
- A title outside the contact book's vocabulary ("SBA Loan Processor") is refused, so that person is not listed at all.
- A bank's own pages are trusted as the bank's own: a page on the bank's site that a principal's account lists as its domain is own-site, whatever
  it holds. The directory cannot tell a leadership page from a customer's post on the same host.
- A title the contact book's list does not know, and a seat form `people.json` does not list, are decisions for a principal (below).
- The generational-suffix and apostrophe rule keeps two such names apart, which can also keep one person apart if a page drops the suffix.
- "Jordan Sample MBA" is its own strict name: the directory does not drop trailing credentials, so a page that writes one makes a second record
  for the same person. Suppression, rejection and deletion (the guard's generous check) still reach it if the guard reads it as the same name.
- Sorting the words means "Jordan Sample" and "Sample Jordan" are one record, even if they were two people.
- Dates: a page without a date on a press host is as old as the first sighting, so a still-current press page can show as stale.

## What later phases add (not built)

A finder job for empty seats on an approved list of sites; confirming a directory person onto an account; weekly rechecks; change events. Each
needs its own load list, hand-off test and forget coverage.

## Decisions for a principal or counsel

1. The placeholders in `people.json`: stale after 90 days, the trust order, the title and departure words, the rank prefixes, the sign-in words,
   and **the title forms for each seat** (`seatTitles`, marked `[CONFIRM]`).
2. **Which press and event hosts to list** (`pressHosts`, `eventHosts`, shipped empty), after reading the hosts `outbound people build` refused.
3. Whether a regulator's page should be enough to call a person **sourced** (as shipped it is).
4. Counsel: whether a directory of named people at banks, built from public pages and kept in the private data folder, fits the firm's CCPA reading
   (B.6.5, open question 25), and whether a name and title from a **press** or **event** page needs a notice or a shorter life.
5. Counsel: an **event** (speaker list) source, together with first-seen and last-seen dates, comes close to the "conference attendance" example in
   B.6.5 item 2 of what a profile built by combining sources looks like. That is why event hosts ship empty.
6. Counsel and a principal: the LinkedIn search link hands a person's name and the bank's name to LinkedIn through the principal's browser.
7. Whether a person once seen should expire from the directory rather than only go stale.
