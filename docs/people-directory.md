# The people directory

Phase 1 of a feature that organizes how the firm finds the people at a bank who decide on loan sales. This phase is the store and its
readers only: **one document per bank** that lists, for each seat that matters, the people the tool has *already seen* in that seat, with the
page that says so. It uses only data the tool already holds. It calls no model and makes no network request. Code: `src/people.mjs`. Rules:
`people.json` (every value a placeholder) and the seats in `contacts.json`. Commands: `outbound people build|show|reject`. The bank page of the
web app shows it read-only.

## What it is for

Today a person is found only as a by-product of a bank brief or a disclosure sweep. The finding sits in a file the next run overwrites, and
nothing tracks who holds which seat at a bank. The directory keeps them: a principal opens a bank and sees, seat by seat, who the tool has
seen, how well each is sourced, and when it last saw them. When records of the directory file are skipped for a missing or bad key or name, the card and `people show` say how many. Where a seat is empty it says so ("Nobody found yet"), which is a list of what to
look for.

## What is stored, and why nothing more

Rule B.6.5, item 2 (`docs/listening-sources.md`): the pipeline must not "build a profile of a person by **combining sources** (a job change,
plus an address, plus conference attendance). Keep only what E7 needs: a name, a role at the institution with a source, and a verified
business address." So the directory stores less, not more:

- a **person record**: the key, the name, the title (as the best source writes it, once it passes the title rules below), the seat or seats, a
  `marker` (interim, acting or co), a `disagree` flag, the first and last dates the tool saw them, and the account that holds them (when an account at this bank has this person);
- for each **source**: the page address, its host and kind, the name and the title that page writes, the seats that title places, the page's date,
  the date the tool read it, that the quote was checked, where it came from (a brief or a sweep) and a reference (`ref`) to the finding or fact.

**No quote is stored.** It stays where it already lives, in the research finding or sweep fact the `ref` points to. There is no biography,
history, education, social link, address, number, photo or notes field. The business address is not here either: it lives on the account (E7).
**No refused host is stored.** The document keeps counts by reason (`refused`), never a host: `outbound people build` shows the hosts the closed
lists refused once, to the person running it, so a principal can decide what to list. Around the people the document holds the bank's key and
name and its own names (a title may end with one), the hosts that made a page the bank's own (hosts only), the build time and the `rejected` list (hashes only). A `quote` or `refusedHosts`
in an older document is dropped on read.

Where it lives: `people/<bank>.json` in the private data folder, never in this repository, named as the disclosure sweep names its own
(`fdic:12345` is `people/fdic-12345.json`). It is built by code from what is already stored; nothing is typed into it, and nothing in it is
sent anywhere.

## The name field

Only the name is stored in the name field. A bracketed or quoted segment ("(she/her)", "(retired)", "Jordan 'Jody' Sample") is removed whole, and a
departure word in it ("retired", "deceased", "former") refuses the source as **departed**. A comma cuts the name unless it is "Last, First" (both
sides capitalised name words, a short left side) or the right side is a generational suffix; a credential after a comma is dropped ("Jordan Sample,
MBA" is "Jordan Sample"). What is left must be **two to five name-shaped words** (letters, hyphen, apostrophe, an initial with or without a dot),
none of them a word of the job-title vocabulary or a departure word; otherwise the source is refused with the reason "name". The card, `people
show` and the LinkedIn search link use the cleaned name only (it is also put in NFKC form, so full-width letters become plain ones), and an older document's name is cleaned on read.

**Personal words after a name.** Two lists in people.json decide, and neither can be complete:

- `nameRefuseWords`: words that are never part of a name (religion, politics, health, family, status, "retired", "obit", "profile", "http", ...). A name with one of them anywhere
  is refused with the reason "name": in any case, joined by a hyphen or not ("Sample-Catholic"), full-width or plain, and with a trailing "s" ("Catholics").
- `nameAmbiguousWords`: words that are also ordinary first names or surnames (Christian, Bishop, Gay, Single, Sober, Grace, Faith, Mann, Latino, ...). Such a word refuses the source
  **only when the name, as written and before any "Last, First" reversal, has three or more words (an initial such as "J." is not counted) and the word is the last one, or the one word after the comma** ("Jordan Sample Gay" is refused; "Robert Gay", "Carol Christian", "Christian Bishop" and "Mary Grace Sample" are kept).
  A name that `personalCheck` flags only because of such a word in an allowed position is kept. The cost: a real three-word name that ends in one of these words (a "Mary Ann Grace") is refused. A descriptor that is also a very common surname (White, Black, Brown, Young, King, Rose, Love, Cross) is not on the list and is not caught; neither are Latino and Latina after a name of two words. An ordinary page whose address holds one of these words ("they", "recovering", "disabled", "cancer", ...) is refused and reported on the terminal; that is a stated limit. A never-a-name word after a comma ("Jordan Sample, Catholic") refuses the source too.
- Whatever else `personalCheck` (the contact book's personal-life check) flags in the raw or the cleaned name also refuses the source with the reason "name".

Nothing of a refused name is stored. The build prints the page address once on the terminal (as for titles), **unless the person is on the suppression list**: the suppression check
comes first for every source, on the raw name, the cleaned name, the title and the page address, and a suppressed source is only counted. No name, address or host of it is printed or returned,
whatever else is wrong with it (the same order is used on read). A "Jordan Sample, Ph.D." is kept as "Jordan Sample" and "Sample, Jordan A." as "Jordan A. Sample"; "fired", "terminated", "dismissed",
"on leave" and "no longer with" are departure words.

## How a person is identified

A record is stored under a **strict key**: the guard's hash scheme (`src/guard.mjs`) over a strict form built in `src/people.mjs` from the guard's
folded words, in **written order**. Honorifics (Mr, Dr, ...) are dropped, a single-letter initial is kept, an apostrophe between letters is kept inside
the word (O'Sample is `osample`), a generational suffix is kept (Jr., II, ...), and there is one narrow comma rule: exactly one comma, both sides only
name words, the left side one or two words, the right side then the left ("Sample, Jordan" is "Jordan Sample"). Two written names are one record only
when their strict keys are equal: "Jordán Sámple", "JORDAN SAMPLE", "Sample, Jordan" and "Dr. Jordan Sample" are one person; "Jordan A. Sample" and
"Jordan B. Sample", "Li Wei" and "Wei Li", "Jordan O'Sample", "Jordan Sample II", "Jordan Sample Jr." and "Jordan Sample MBA" are separate records. A
trailing credential written without a comma is not dropped. Names in any script get a key; a name that mixes scripts inside one word is refused.

**Splits are shown, not merged.** When two records in one seat share the first and last name words, each row says "may be the same person as <name>". Credentials (MBA, CPA) and
generational suffixes (Jr., III) are left out of the comparison, so "Jordan Sample MBA" and "Jordan Sample" are shown as two rows that may be one person; they are not merged.

**Rejecting removes exactly one record.** `outbound people reject` removes the record named and puts its strict key (only) on the rejected list; the
message says what was removed. A later spelling with the same strict identity stays rejected; a different strict identity is a different candidate.

**Suppression and deletion use the guard's generous forms and fail towards removing.** A deletion request for "Jordan Sample II" also removes "Jordan
Sample Jr." and "Jordan O'Sample" at that bank, **on purpose**: a wrong removal costs a rebuild, a wrong keeping costs a person's privacy. It also
takes the removed records' own keys, and the strict key of the target, off the rejected list, so no key of a forgotten person is left behind.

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
a host-like token ending in a common suffix, encoded or in base64); or is a **sign-in, members-only or attendee area**: a host label or a whole path segment (a file extension allowed) that is `login`, `signin`,
`auth`, `sso`, `oauth`, `owa`, `webmail`, `mail` with digits, `intranet`, `extranet`, `portal`, `client-portal`, `myaccount`, `employees`,
`secure`, `account(s)`, `online-banking`, `olb`, `ebanking`, `member(s)`, `members-only`, `citrix`, `vpn`, `remote`, `sharepoint`, `hr`,
`employee-directory`, `attendees`, `attendee-list`, `roster`, `participant-list`, `delegate-list`, `wp-admin`, `wp-login` and the rest of
`signInWords`, or a file name starting with `login`, `attendee`, `registrant` or `authenticat` (`signInPrefixes`). `/about/leadership` and
`private`, `internal`, `restricted`, `password-protected`, `participants`, `delegates`, `paywall` and `registration`; a segment that **pairs** a people word (member, members,
membership, staff, employee, attendee, participant, delegate, registrant, subscriber) with an area word (directory, list, roster, area, only, portal, zone) as hyphen or underscore parts
(`members-area`, `staff_directory`, `attendee-list`) is refused too. `/about/leadership`, `/about/our-staff`, `/about/members-of-the-board-of-directors` and
`/community/membership-benefits`, `/about/staff` and `/staff/` pass (a bare "staff" is an ordinary page; `staff-directory`, `staff-list` and `staff-portal` are not); `/attendees`, `/premium/` and `/subscribers/` do not. A page address that carries personal wording is refused with the reason "address" and listed on the terminal like a refused name. Only wording that needs no cue is looked for (a job title in
a path is not a cue): the contact book's words that are personal wherever they stand, `nameRefuseWords` (except ordinary page names such as profile or bio) and "sober", "N years old", "aged N", "mother of ...", and an
email address in a query value or the fragment. A run of digits in a path, or in a query value under an ordinary key (an id, a date, a CIK), is not read as a phone number unless it is written in a phone shape. Under a contact key (phone, tel, mobile, cell, fax, email, mail, contact) a value that holds an email address or seven or more digits refuses the page; a plain word there (`?contact=board`) does not. The floor of blocked sites covers LinkedIn under **any suffix** (linkedin.cn, linkedin.co.uk),
xing, theorg, the archive.today family and the people-search and sales-lead sites we know (the floor names known sites and is **not complete**; LinkedIn look-alikes with a host label `linkedin`, `linked-in` or `linkedln` are
included). A trusted host is a principal's recorded decision, and the floor still wins: such a host can never be listed in `pressHosts`, `eventHosts` or the regulator hosts (a validation
error names it, and the build refuses it again), and the build never calls it "a host nobody listed". A stored directory is checked again on every read (address, kind,
sign-in, title) and trusted no further than the rules would trust it now.

## Titles

A title is stored only when it is a bank's job title, as the source writes it. A **bracketed or unbalanced segment is removed whole first**
("Chief Credit Officer (61)" is "Chief Credit Officer"; a departure word or a personal word in it still refuses the source). The title is cut at the
first semicolon, " since ", " from ", " effective " or the first digit. A **departure word** in it or in the part cut off (`until`, `through`, `former`,
`retired`, `emeritus`, `emerita`, `ex`, `previously`, `past`, `outgoing`, ...; `titleRules` in `people.json`) refuses the source as **departed**. It may
use letters, spaces and `. , & / - '` only, at most 16 words; it must pass the contact book's personal-life check (`personalCheck`; the people build has
no confirm path, so every `ok:false` is a refusal); and every word must be in the contact book's closed job-title vocabulary (`titleProblem`) extended
by the words of `titleVocabulary` in `people.json` (interim, acting, co, clo, cfo, bancorp, ...) and the words of the bank's own names. "Treasurer of
the Anytown Little League", "devoted father of three" and "SBA Loan Processor" are refused, and the source is not stored; each refusal is counted by
reason. A page whose title the vocabulary refuses is listed by **address** (with its count) by `outbound people build`, on the terminal only and not
stored, so a principal can look at it.

## Seats

A title is read **in parts**. A trailing "of the Company and the Bank", "of the Bank", "of the Company", "of <the bank's own name>" or ", <the bank's
own name>" is set aside; the rest is split at commas, slashes, ampersands and "and". A part that is only a **rank** (executive vice president, senior
executive vice president, group senior vice president, first vice president, senior vice president, vice president, evp, sevp, svp, fvp, vp, and
"director" standing alone) is ignored, and a rank in front of a part is stripped. A person is placed in **each seat one of whose forms equals a part**
(`people.json` `seatTitles`, placeholders marked `[CONFIRM]`; the seats are `contacts.json`'s). "Chairman and CEO", "Chairman, President and CEO",
"President, CEO and Director", "Senior Executive Vice President, CCO", "Chief Credit Officer & EVP", "Chief Credit Officer, Acme Bancorp" and "Executive
Vice President and Chief Credit Officer of the Company and the Bank" are placed. "Regional President", "Assistant to the President", "Deputy Chief
Credit Officer", "Vice President, Special Assets" and "Senior Credit Analyst, Special Assets Group" are not: **department-only forms are not listed**,
so a vice president of special assets does not hold the head's seat. A leading **interim**, **acting** or **co-** is removed for placement and shown
beside the holder. A person placed in more than one seat is listed under each, flagged ("Listed under each seat its title names."). A person who is
placed nowhere is shown under **"Not placed in a seat"**, never as a holder. A seat with only a candidate says "No confirmed holder; 1 candidate
below", never "Nobody found yet". Placement is recomputed on every read.

## States

Computed whenever a record is read, never stored (`personState`):

- **candidate**: no page of the bank's own site, no confirmed filing and no regulator page;
- **sourced**: one of those;
- **corroborated**: two sources of different **kinds** that place the person in the **same seat**, one of them the bank's own site or a confirmed
  filing, and the sources do not disagree. An unplaced title, or a source with no title, corroborates nothing. Two own-site pages, on one domain or two,
  are one voice;
- **on an account**: an account at this bank has this person;
- **stale**: the newest page is more than `refreshDays` old. A dated page is as old as its date, compared at the precision it gives (a year or a
  month in the current period is not in the future; a later one, or an impossible one such as 2026-02-30, is no date). An undated page of the bank's own site with a checked quote is as fresh
  as its latest read. Any other undated page is as old as the first time the person was seen;
- **roles disagree**: two sources place the person in seats with none in common ("sources name different roles"). An unplaced title disagrees with
  nothing. The record then takes its seat from the newest dated own-site, filing or regulator page (press never overrides), and the table shows every
  title with its page date and host.

A candidate is **shown apart**, under its own heading, never as the person in a seat, and with no LinkedIn link. Nothing here lifts a guard rule.

## Suppression on read, and failing closed

A person suppressed after the last build is hidden on read: `outbound people show` and the web card drop any person, and any source, that the
suppression list covers (the guard's generous check, with the bank's names and key), and count them ("1 person or page hidden"), never naming them.
`LOADS.peopleShow` is therefore the directory and `suppression.json`. A missing suppression file means no suppressions (as the guard's own loader
reads it). A file that **cannot be read**, or whose `entries` are not a list, stops the read and the build: the CLI stops with a message naming the file,
and the web card says the suppression list could not be read and shows nobody. A directory document that cannot be read (including one whose `rejected`
list is not a list of strings) is damaged: the card says so and shows nobody. A person is also never written by a build when the address on an account
that holds them is suppressed. Rebuilding is idempotent, keeps `firstSeen` and the rejected list, and never deletes a person only because the latest
brief no longer mentions them: they go stale instead.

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

## Worker job

The directory is also built on the platform: the worker job `people.build` (`src/platform/worker.mjs`, `runPeopleBuild`). It runs the same `buildPeople` as the CLI, one unit of work per bank, so one bank's
conflict or failure never loses another's. No network, no model, no key.

- **Parameters:** `{ "bank": "fdic:<CERT>" }` builds that bank; none builds every bank that has an account (the CLI's `--all`). `outbound enqueue people.build [--bank fdic:12345]` queues it. Any other parameter, or a
  malformed bank key, fails the job with the reason `bad_parameters` before anything is loaded.
- **Counts only.** The worker's logs are public and a job's result is stored and shown on the status page, so the result holds numbers: `banks`, `built`, `failed`, `failedBy` (counts by failure code),
  `records`, `seatsFilled`, `seatsEmpty`, `sources`, `suppressed`, and `dropped` (counts by reason code). It never holds a name, title, page address, host, bank name or bank key, and a failure is a code
  (`suppression_unreadable`, `directory_unreadable`, `conflict`, `nothing_to_build`, `error`), never the error's text. The refused names, titles, addresses and hosts that the CLI prints to the terminal are never printed,
  returned or stored by the job.
- **Fails closed.** An unreadable `suppression.json` fails the job and writes nothing. A bank whose directory file cannot be read fails that bank without overwriting it, and the job reports failure (`ok: false`) while the other banks are still built.
- **Migration:** `supabase/migrations/20261210120000_jobs_people.sql` adds the kind to the database's list. The documents table's path rule already accepts the directory's `people/` paths. The owner applies it.
- **Rebuild button:** the bank page's people card has "Rebuild this list", which queues `people.build` for that one bank (the key is checked as `fdic:<CERT>` and as the page's own bank on the server; nothing else can be queued through it), and does not queue another while one for this bank, or for every bank, is queued or running. The card shows the state of the latest such job, and the Status page a line from its counts; neither shows a name, title, page address or host. If the database does not know the kind yet, the card says the migration has not been applied.
- **Schedule:** a weekly enqueue step in `.github/workflows/platform-worker.yml` (Sundays), off unless the repository variable `PEOPLE_BUILD_ENABLED` is `true`; apply the migration first, or the database refuses the kind.

## Known limits

- A page on the bank's own site, or a regulator's, is trusted as the bank's or regulator's. The sign-in and attendee list catches common wording only: the shapes above are refused (a people word with an area word, and the listed words), but
  a members area under an unusual name still passes. The directory cannot tell a leadership page from other content on the same host.
- A misspelling ("Jordan Sammple") is another name, to the guard and here; a suppressed name does not catch it.
- A personal word that is also a surname (Christian, Bishop) in a name, and a personal remark in Title Case after a comma ("Robin Example, Cancer
  Survivor") can be mistaken for "Last, First" only when the left side is one word; otherwise it is cut.
- A person's surname alone in a page address (`/news/sample`) is not read as the person, and forget's matcher decides what else it removes from an
  address (a form such as `j-sample` is for the guard's shared matcher; `test/people-round4.test.mjs` has a `todo` test for it).
- The host-like test on a path segment or query value refuses a segment such as `acme.com` or `report.io` that is a file or page name ending in a
  common suffix: a false positive, accepted.
- A title outside the contact book's vocabulary ("SBA Loan Processor") is refused, so that person is not listed at all; the build prints the page.
- "Jordan Sample MBA" (a credential without a comma) is its own strict name, and "Jordan Sample" and "Jordan Sample Jr." are two records: a page that
  drops or adds a suffix or a credential makes a second record. Suppression and deletion (generous) still reach both.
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
