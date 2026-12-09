# The contact book

A feature that makes each interaction with a bank teach the tool more about the bank's contact. So far it is the store only: a principal
records what was learned, by hand, and can take it back. No model reads or writes it. Code: `src/contactbook.mjs`. Rules: `contacts.json`
(`seats`, `knowledge`; every value a placeholder). Command: `outbound contactbook ...`.

## What it is for

Each account has at most one person. What the firm learns in dealings with that person (who else at the bank takes part in a sale, how the
bank decides, what it cannot do, what each side promised) used to stay in a single call's outcomes. The contact book keeps it, per account,
with its source and a date after which it stops counting.

## The reading of rule B.6.5 it rests on

The pipeline keeps only a name, a sourced role at the institution and a verified business address (item 2), infers or stores nothing
sensitive about anyone (item 4), keeps nothing after a deletion request (item 6) and sends no personal data from a new source to a model
(item 8). So an item describes **the seat** (the job at the bank), **how the bank decides**, and **the firm's own dealings with the bank**.
It never describes the person's life. This is a reading of the rule, and it is a decision for a principal and counsel (below).

## The shape of the document

One document per account, `contactbook/<accountId>.json` in the private data folder, never in this repository:

```
{ accountId, seat: { id, person, personAlt, setBy, setAt } | null,
  items: [ { id, kind, text, seat, [seatRef | title], [who], [byDate], source, observedOn, expiresOn, person, personAlt, status, ... } ],
  nextId, forgotten?: [ "YYYY-MM-DD", ... ] }
```

- **`person`** and **`personAlt`** stamp the seat and every item: hashes of the person's name tokens and the ACCOUNT ID (`personKeys` in
  `src/contactbook.mjs`; the tokens come from `nameTokens` in `src/guard.mjs`: accents folded, initials and honorifics dropped, "Last, First"
  read as "First Last", any script). `person` is all the tokens; `personAlt` is the first and the last token only. The name is not stored, and
  nothing about the institution is in the key, so setting or changing the institution's key, or renaming the bank, orphans nothing.
- **`nextId`** is a counter that survives a deletion, so an id (`i7`) is never given to a different item. A document with no counter, or one
  behind its highest id, takes the highest id plus one.
- **`forgotten`** is a list of the dates on which a deletion request removed something from the book. Never a name. Readers only show it.
- **Status:** proposed, confirmed, rejected, withdrawn, superseded or done.

### The person stamp, and what is "current"

Only what is stamped with the account's **current** person counts, and the comparison is **strict**: `person` must be equal (the same name
tokens; "Jordan A. Sample" and "Jordan Sample" are the same, "Jordan Alex Sample" is not). When in doubt, nothing is inherited. `knownFor`,
`unknownKinds`, the bank roster, confirming an item and closing one all compare the stamp with the key of the person now on the account. An
account with no person, or one whose person is **suppressed** (an opt-out or a deletion request), has nothing current; the principal's view
says so in one line. When a new person is named on an account (`accounts.setPerson`: "nothing of the last one carries over"):

- the seat and the items of the last person are **not shown as held and not used**; the new person starts with no seat and no items;
- `contactbook show` lists them in a separate section, "From dealings with a previous contact: kept for the record, not used", without any
  name (none is stored);
- a proposed item from the last person cannot be confirmed for the new one; a single kind's confirmed item of the last person is neither
  superseded by the new person's nor blocks it.

Nothing is recorded when no key can be made (a name with no letters or digits): the seat and the item are refused, never stored with an empty
stamp. An entry with **no stamp, or a stamp of an earlier form**, is nobody's: it is never current. No book exists in either earlier form (the
store has not been merged), so there is no migration; a deletion request drops such entries from the book of the account it is run for.

The stamp is a hash of a name, so, as with the suppression list, someone who already has a name can test a guess. It is not a disclosure to
anyone who lacks the data folder, and it is removed with the item.

## What an item is

Each item has a kind, a short text (400 characters at most), the seat held at the time, a source, the date observed, the date it stops
counting, the person it came from, and a status.

- **Kinds** (a closed set): `role`, `decision_process`, `other_decider_seat` (another seat from the list, or a short job title; never a name),
  `constraint`, `channel_or_timing` (business channels only), `commitment` (who: us or them; by date) and `next_step` (by date).
  `tenure` and `public_statement` are listed and switched off.
- **Sources:** `interaction` (a call, meeting or email, with its date) for every kind; `public` (an https page, a quote and the date it was
  read) for `role` only. The validator refuses `public` in the `sources` of any other kind that is switched on, and the code refuses it too,
  so allowing it elsewhere is a code change, not a rule-file edit. A public page must be on **one of the account's confirmed institution
  domains** (`account.domains`, the same domains `add domain` confirms; a subdomain counts) **or a regulator's site** listed in
  `knowledge.publicSourceHosts` (placeholder: fdic.gov, occ.gov, federalreserve.gov, sec.gov). A bare IP address is refused. A site in
  `models.json` `research.fetchBlockedDomains` (LinkedIn, social sites, people-data brokers) is refused as well, as a second line.
- **Expiry:** a year after it was observed (180 days for how to approach the seat); a commitment 30 days, and a next step 14 days, after its
  date. All placeholders. Expiry is worked out when an item is read. Nothing rewrites the document, and an expired item is kept, only no
  longer known.
- **Dates:** a commitment's or next step's `byDate` must be a real date, not before the day it was said, and no more than
  `knowledge.byDateHorizonDays` (placeholder: 1095) from today.
- **Single kinds** (`role`, `decision_process`, `channel_or_timing`, `next_step`): a newer confirmed item of the same person replaces the
  earlier one, which is kept as superseded and names its replacement. An older item than the one already confirmed is refused. **Withdrawing**
  the confirmed item brings back the most recent superseded one, if it is unexpired and is the current person's; otherwise the kind is unknown
  again. (Rejecting concerns only a proposed item, which never replaced anything.)
- **Done:** `outbound contactbook done` marks a confirmed commitment or next step done (who, and the day). A done item is not open: `knownFor`
  leaves it out, a principal's view shows it, and the kind counts as unknown until a new one is recorded.
- **A job title** (`other_decider_seat`): a closed vocabulary. Every word must be in `knowledge.titleWords` (job words: officer, head, chief, ...),
  `titleAreaWords` (credit, lending, loan, review, special, assets, workout, commercial, real, estate, risk, treasury, operations, ...),
  `titleConnectives` (of, and, the, ...) or be a word of a seat's `titleKeywords`, and at least one must be a job word. A name, "J. Sample,
  credit officer", "Sample, Chief" or "Mr Sample the treasurer" cannot be written that way. The refusal names the word and says a principal
  can add it to the list if it is a real job word. A title that holds all the name tokens of a person on file at the bank is refused first,
  without repeating the name. All the lists are placeholders.
- **The text** (at write time and again on confirm) may not hold: (a) any name token of a person on file at the same bank (the account's own
  person and the person of every account of the same institution): a whole word, capitalised or in capitals (a token of two letters:
  capitalised only); (b) an honorific and a capitalised word ("Mr Smith"); (c) words or opinions pinned on a named person ("X said",
  "per X", "according to X", "X told us", X a capitalised word that is not a pronoun or a word of the bank's own name); (d) a quoted passage of
  `knowledge.quoteWordLimit` (6) words or more. The contact's own words belong in the source quote, which `knownFor` never returns. A person
  who is not on file cannot be recognised by name: (b) to (d) are what catches a stranger's name.
- **Ids:** an item's id comes from `nextId`, never reused, even after a deletion empties the book.
- **Duplicates:** a proposed item carries `source.proposalId` and `source.index` (its place in the proposal); the same pair is never stored
  twice, whatever became of the first (a rejected one is not proposed again). A proposal id with no index is a duplicate when the kind and text
  are the same; a public page is a duplicate when the kind, address and quote are the same.
- **A seat removed from the rule file** is not dropped: the roster still shows it, marked "no longer in contacts.json".

### Hand entry, proposals and confirming

By hand an item is confirmed by the principal who records it. A later phase will add items as `proposed` (with the proposal it came from, its
index and the words it rests on; `proposedBy` is an id such as `call.extract`, never a name), and a principal confirms or rejects each.
**Confirming runs every check again**, with the principal's edits (`text`, `title`, `seatRef`, `who`, `byDate`, `kind`) applied, under the rules
as they are then: the personal-life check, the kind being on, the source, the dates, the title. The names of the fields that were edited are
kept on the item. The source stays as it was said. Only a confirmed, unexpired, open item of the current person, of a kind that is enabled
now, is "known".

## Readers

- `knownFor({ dir, id, today, rules })` is the **one** reader later phases use. It returns, as plain data, only: `id` (`contact:i3`), `kind`,
  `text`, `seatRef` or `title`, `who`, `byDate`, `observedOn`, `expiresOn`. **Not** the source (the quote is the person's own words; the
  address; the channel), not the principals' names, not the person keys. It filters to kinds that are enabled in the rules passed, which are
  checked first. It returns nothing for an account whose person is suppressed. **It runs the names check again against the people on file
  now** (a person can be put on file after an item was written) and leaves out an item that fails; the number left out is the array's
  `withheld` property (not part of its data or its JSON). It also leaves out an item whose text or title mentions a **suppressed** person (a
  forgotten person is no longer on file, so the names check cannot see them), found as `mentionsSuppressed` in `src/sweep.mjs` finds them (the
  suppression entries are hashes; every name the bank goes by and its key are tried), and counts it in `withheld`. It reads `accounts/` and `suppression.json`, so a later phase's load list must hold
  both. `test/contactbook-handoff.test.mjs` proves the projection holds nothing else.
- `unknownKinds({ dir, id, today, rules })` lists the enabled kinds with nothing current and open: id and label.
- `principalView({ dir, id, rules, today })` is the full reader for a principal's screen: everything, with state, split into the current
  person's and a former contact's, whether the person is suppressed, and which items a later step would not be handed. Not for a model.

## The personal-life check

It reads **English only**, and it is a **floor**: a principal reads every item before it is confirmed, and a refusal is never a promise that what
passed is harmless. Before anything is stored, the text, a job title and a quote are checked, and again when a principal confirms. A principal's
name (`--by`) and a proposer's id are checked too: a name field may hold no email address, phone number or street address, and `proposedBy`
must be an id. The text that is stored is the normalised text (NFKC, invisible format characters removed), not the raw input.

The text is **normalised** for the check: NFKC (full-width letters, digits and the full-width at sign become ordinary), invisible format
characters removed (zero-width space, soft hyphen), the Cyrillic and Greek letters that look like Latin ones folded, marks inside words
taken out ("husb-and", "w.i.f.e"), letters spaced out joined ("h u s b a n d"), and one space inside a long word allowed ("husb and"). Then:

- **Email:** an address, one with no dot in the domain, one with spaces round the at sign, and the spelled-out forms ("jordan at acmebank dot
  test", "[at]", "(dot)", "jordan at acmebank.test", "acmebank dot test"). The message says an address belongs on the account.
- **Phone:** runs of digits with spaces, dots, dashes, slashes or brackets between them, of 10 to 15 digits, a 10 to 15 digit run, the 7-digit
  form ("555 0100"), and seven or more digit words in a row ("five five five ..."). Dates (2026-12-01, 12/09/2026), dollar amounts, numbers with
  thousands separators and lists of years do not count, and a loan count or an amount under 10 digits passes. The message says a phone number
  belongs on the account and that a loan, ticket or reference number does not belong in an item either; leave it out.
- **Address:** a number, up to four words and a street word (Street, Avenue, Road, Boulevard, Terrace, Circle, Parkway, Highway; and Drive,
  Lane, Court, Way, Place, Trail, Square and their abbreviations when the words around them are capitalised, so "30 days on the way" and "12
  loans in place" pass), and a PO box. The message says a business address belongs on the account.
- **Three outcomes for words, in `contacts.json`.** Word lists alone cannot settle the ambiguous cases, so a principal is put on exactly those.
  - `knowledge.refuse`: words and phrases about a person's life that no business use needs (wife, husband, spouse, chemo, widowed, hubby, mom,
    hospice, miscarriage, FMLA, pregnan*, Christian, Muslim, Jewish, Baptist, Ramadan, GOP, "her ex", "friend of", ...). **Refused; no
    override.** A plural, "s" or "'s" after a word counts as it; a term ending in `*` matches any ending.
  - `knowledge.confirm`: wording that is risky whatever surrounds it (surgery, mental health, treatment for, diagnosis, on leave for, had a baby,
    union member, "a stroke", "goes to mass", ...). **Not stored unless the principal adds `--not-personal`** (API `notPersonal: true`), which is
    recorded on the item with who and when (`notPersonal: { by, at, about }`; `knownFor` does not expose it). The message says what was matched,
    why it may be personal, and what to do: reword it if it is about a person; add `--not-personal` if it is about the bank's business.
  - `knowledge.confirmWithCue`: words that are usually business (hospital, church, funeral, rehab, child, son, daughter, mother, sick, lives,
    recovering from, "a democrat", "voted for", dating, ...). The same, but **only when a personal cue is in the same sentence**
    (`knowledge.personalCues`): he, she, him, his, her, hers, they, them, their, "contact", the role nouns of the title vocabulary (CCO, CFO,
    president, officer, lender, head, chief, manager, ...), or the sentence opens with a bare verb with no subject (`knowledge.cueVerbs`:
    "Goes to temple", "Lives in ..."). ("member", "back" and "date" are not listed alone: "back pain", "dating" are phrases.)
  - `knowledge.ordinaryPhrases` ("surgery center", "credit union", "funeral home", "child care", "family office", "hospital loan", "stroke of the
    pen", ...) are taken out of the text before any list is looked at.
  - A proposal may carry confirm wording (nobody has confirmed it); **confirming it runs the check again** and needs the flag. A refuse outcome
    can never be flagged away. The reviewer's 34 sensitive texts all end in refuse or confirm; its 34 ordinary banking texts are all accepted
    (`test/contactbook-round3.test.mjs`). Every key of every list is checked, any category name may be added, and the five original categories
    are required in `refuse`.

A refusal names the category and the one matched word or phrase, and nothing refused is stored anywhere (the audit log holds ids and codes).

**Decisions where the rule left room.** Bare `home`, `health` and `family` still pass, so `home office`, `health of the portfolio` and `family
office` are accepted; so are `parent bank`, `credit union` and `church loans`. Possessive phrases are listed for `his`, `her` and `their`.
"Friend of" is in the lists (relationships): who knows whom is a profile of a person built from what was said. A business remark still
passes ("The president has final say on any sale"). "Lives in", "hospital" and the like are cue words (they need a cue), where the review
suggested "lives in" for the always-confirm list: "The file lives in the shared drive" is not about a person, and "The CCO lives in ..."
and "Lives in ..." are caught by the cue.

**Its limits.** It cannot read a sentence. It reads English: "Su esposa está enferma" passes. It misses a euphemism ("going through a
separation"), an age, retirement plans, a club, a politician's name, a cue-less remark ("Out for surgery next week"), and anything by
implication. A listed always-word in a business use is refused ("Cancer center loans"): reword it. It does not read the quote's meaning, only
its words. A person's name is recognised only when the person is on file at the bank (see the text and title rules above), and then only
when written as a name (capitalised, or in capitals): a person named Will Price on file does not stop "the bank will sell if the price is
right". A phone-shaped or long digit run is refused even when it is a loan number.

## What is switched off, and why

`tenure` and `public_statement` describe a named person from public sources. Rule B.6.5 item 2, as worded, keeps only a name, a sourced role
and a business address. They stay off (`enabled: false`, marked `[CONFIRM]`; the code refuses them, and refuses a rule file that turns one on
with the marker still in it) until a principal and counsel decide. They still list `public` as a source, to say what they would need; the
validator allows that only while they are off.

The seats list is **not** marked `[CONFIRM]`: a seat id is a label for a job at a bank, never data about anyone, and the list is used as
shipped. `seatsNote` says it is a PLACEHOLDER a principal may edit, and why it carries no marker.

## A deletion request

`outbound account forget-person` **needs a name** (`--name`) for anyone who is not the person on the account now: an address alone stops
before anything is changed, whether or not a book exists, because the books are found by name (the stamps are hashes of it). Then it walks
**every book**:

- **the account it is run for, when the forgotten person is its current person: the book is emptied** (the seat and every item, whatever stamp
  it carries). A corrected spelling or a changed surname leaves earlier entries under another stamp, so they would not be found by the name;
  emptying the book is the safe side. *Known limit: correcting a name on an account makes the earlier items read as from a previous contact
  (the stamp is of the name tokens); there is no re-stamp command yet.*
- **at their bank** (an account of the same institution, an account that holds them now, or an account that no longer exists): drops the seat
  and every item whose `person` equals theirs, or whose `personAlt` (first and last name) equals theirs; "Jordan A. Sample", "Jordan Alex
  Sample", "Sample, Jordan" and "Sample Jordan" go with "Jordan Sample". **A first-and-last-name match only is not deleted when the entry
  carries the stamp of that account's current person** (a different person with the same first and last name): that account is returned for a
  look. An entry with a stamp of an earlier form goes from every book at the bank; one with no stamp goes from the book of the account it is run
  for and of an account that holds them now;
- **at another institution**: **never deleted** (the same name may be someone else); a book that holds a matching stamp, strict or first-and-last,
  is returned in the result (`contactbookReview`), and the command prints one plain line telling the principal to look at that book and, if it is
  them, run the deletion from that account.

Then, **in every book**, their name is redacted in every free-text field (text, title, quote, address): the full name in either order (letters with
accents, and the letters of the fold table in `src/guard.mjs` such as ø, ł, ß, found as written or folded), an initial and the surname ("J.
Sample", "J Sample", "jsample"), a handle ("jordan.sample", "jordans"); in a book at their bank, each name token on its own too (three letters or
more, whole word, capitalised), "Jordan S.", and the capital initials ("J.S.", "J. S.", "JS"). A character outside the basic plane (an emoji) never
stops the redaction. This is the contact book's own pass; the older stores keep their own matcher. The document is not deleted (it cannot be,
inside a unit of work); it keeps its `nextId` and gains the date in `forgotten`. After a deletion nothing `knownFor` returns from a book at the
bank holds a token of the name (`test/contactbook-round2.test.mjs`).

The deletion leaves a suppression entry (hashes only; a name in any script is a name, `src/guard.mjs`). No seat or item can be recorded for a
suppressed person, and the person cannot be named on an account again; if one were forced on the account, the book would still refuse.

## Where it can and cannot be read

`contactbook/` is in the load list of the book's own two actions and of a deletion request, and of nothing else. A change loads `accounts/`
(to see the bank's other people for the names check), `suppression.json` and the one account's book, never another account's book. Showing the
bank loads `accounts/`, `suppression.json` and `contactbook/` (the roster, and a suppressed person's items shown as not used). No
model-facing action (research, drafting, call prep, the call notes and extract, the call desk, the sweep) can read it, and no model-facing
source file names it (`test/contactbook-handoff.test.mjs`). The platform's path rule (letters, digits, `_ . / -`) already admits
`contactbook/<id>.json`; there is no list of allowed folders.

## Before any model reads it

`knownFor` is read by nothing but the book's own code and the principals' screens. `test/contactbook-round3.test.mjs` fails if any other file
under `src/` (or `cli.mjs`) uses it. **The first model-facing reader must not be added before free text has a further check**: a person who is
not on file cannot be recognised by name, and nicknames ("Jordy"), initials, and words quoted without quotation marks pass the checks above.
The checks are a floor for what a principal reads, not a screen for what a model sees.

## What later phases will add

2. The call-notes extractor proposes items. **The proposals stay with the call** (`calls/`), like the extractor's other output, and reach the
   book only when a principal confirms them (`addItem` with `status: 'proposed'` then `confirmItem`, or `addItem` with the principal's name).
   So the model-facing notes step never loads the book, and the book's loads are not widened for it.
3. Call prep reads confirmed items (`knownFor`) and says what is still unknown (`unknownKinds`). Phase 3 will change the hand-off test,
   deliberately, in the same commit.
4. A dated next-step suggestion computed in code from the open commitments and next steps (`knownFor` leaves done ones out).

The shape above (the person stamp, `nextId`, the dated `forgotten`, `done`, the `(proposalId, index)` pair, edits at confirmation) is what
those phases need, so the document does not change again for them.

## Decisions for a principal and counsel

1. **The reading of B.6.5 itself.** Is a role at the bank, a decision process and the firm's own dealings, recorded against an account whose
   person is named, within items 2 and 4? Decision D13 and open question 25 in `docs/listening-sources.md`.
2. **Whether `tenure` and `public_statement` may ever be turned on.**
3. The seats, the expiry periods, the horizon, the title words, the regulators and the `refuse` words in `contacts.json` are placeholders to review.
4. Known and left for a later round: two writers that read the same document can lose an update (`saveBook` is a plain write: a lock or a
   compare-and-swap is needed when the CLI and a worker both write); and two single-kind items observed on the same day are ordered by
   when they were recorded.
5. Whether the items of a former contact should be kept for the record at all, or removed when the person is replaced (today they are kept,
   apart and unused, and removed by a deletion request).
