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
- **The text** (at write time and again on confirm): a **reminder** to the principal who is typing, with a recorded flag (below). It flags: (a) any
  name token of a person on file at the same bank (the account's own person and the person of every account of the same institution; when a name
  on file has a comma and only title words after it, "Jordan Sample, Chief Credit Officer", only the part before the comma), written as a name:
  capitalised or in capitals, a token of two letters capitalised only; (b) an honorific and a capitalised word ("Mr Smith"); (c) words or opinions
  pinned on a named person ("X said", "per X", "according to X"), where X is not a role: a subject made of title or seat words (the CCO, the
  committee, management, the special assets group) is a role, and "The CCO wants bids by Friday" is stored without the flag; (d) a quoted passage
  of `knowledge.quoteWordLimit` (6) words or more. The contact's own words belong in the source quote, which `knownFor` never returns.
- **Every stored free-text and name field** (text, title, quote, `--by`, `proposedBy`) is stored as `normaliseStored` makes it (NFKC, invisible characters removed, every control character such as ESC, backspace, NUL or a C1 character turned into a space), and every
  detection (names, personal words, a deletion request) runs on a normalised and folded copy, so a zero-width character, a soft hyphen or
  mathematical letters cannot hide a name or a word.
- **Ids:** an item's id comes from `nextId`, never reused, even after a deletion empties the book.
- **Duplicates:** a proposed item carries `source.proposalId` and `source.index` (its place in the proposal); the same pair is never stored twice. A
  proposal id with no index is a duplicate when the kind and text are the same; a public page is a duplicate when the kind, address and quote are
  the same. A rejected proposal is **removed from the file**, text and quote with it; the book keeps only the pair (`rejected`), so it is not
  proposed again.
- **A seat removed from the rule file** is not dropped: the roster still shows it, marked "no longer in contacts.json".

### Hand entry, proposals and confirming

By hand an item is confirmed by the principal who records it. A later phase will add items as `proposed` (with the proposal it came from, its
index and the words it rests on; `proposedBy` is an id such as `call.extract`, never a name), and a principal confirms or rejects each. **A
proposal is checked exactly like a confirmed item**: text that would need the flag cannot be stored as a proposal at all, and a proposal cannot carry
the flag (nobody has taken responsibility for it). **Confirming runs every check again**, with the principal's edits (`text`, `title`, `seatRef`,
`who`, `byDate`, `kind`) applied, under the rules as they are then: the personal-life check (and the flag, if the principal's edit needs it), the
kind being on, the source, the dates, the title. The names of the fields that were edited are kept on the item. The source stays as it was said.
Only a confirmed, unexpired, open item of the current person, of a kind that is enabled now, that was stored without the flag, is "known".

## Readers

- `knownFor({ dir, id, today, rules })` is the **one** reader later phases use. It returns, as plain data, only: `id` (`contact:i3`), `kind`,
  `text`, `seatRef` or `title`, `who`, `byDate`, `observedOn`, `expiresOn`. **Not** the source (the quote is the person's own words; the
  address; the channel), not the principals' names, not the person keys. It filters to kinds that are enabled in the rules passed, which are
  checked first. It returns nothing for an account whose person is suppressed. **It runs the names check again against the people on file
  now** (a person can be put on file after an item was written) and leaves out an item that fails; the number left out is the array's
  `withheld` property (not part of its data or its JSON). It also leaves out every item stored with `--not-personal`, and leaves out an item whose text or title mentions a **suppressed** person (a
  forgotten person is no longer on file, so the names check cannot see them), found as `mentionsSuppressed` in `src/sweep.mjs` finds them (the
  suppression entries are hashes; every name the bank goes by and its key are tried), and counts it in `withheld`. It reads `accounts/` and `suppression.json`, so a later phase's load list must hold
  both. `test/contactbook-handoff.test.mjs` proves the projection holds nothing else.
- **What `knownFor` withholds, exactly:** items stored with `--not-personal`; items whose text or title holds a name token of a person on file at the
  bank (or of a suppressed person), written as a name; an honorific with a name; reported speech pinned on a named person; a quotation of six words or
  more. **It does not recognise a stranger's name**: "Taylor Example on the board approves every sale." is returned. Nothing calls `knownFor` today,
  and it must be looked at again before any model-facing step uses it.
- `unknownKinds({ dir, id, today, rules })` lists the enabled kinds with nothing current and open: id and label.
- `principalView({ dir, id, rules, today })` is the full reader for a principal's screen: everything, with state, split into the current
  person's and a former contact's, whether the person is suppressed, and which items a later step would not be handed. Not for a model.

## The personal-life check

**What it is.** A reminder to the principal who is typing, in English only. A word list cannot recognise every way of writing something
personal, so it is not a wall. The walls are elsewhere and are exact: contact details are refused by pattern; anything a list flags is stored only
with a deliberate, recorded flag; `knownFor` withholds what it can recognise as personal or as naming someone (below); a deletion request removes whole
items; no model-facing action can load the book (`LOADS`, `src/uow.mjs`).

**Refused, no override: contact details in item text, in two tiers.** Real-syntax addresses and phone-shaped numbers are refused; anything spelled out to
get round that is a reminder only, stored under the flag with who and when.
- *Refused, flag or no flag:* an email address in real syntax (after NFKC, and after `%40`, `&#64;`, `&#x40;` and `&commat;` are read as an at sign;
  a domain with a dot may start with a letter or a digit ("jordan@53.com"), one with no dot must start with a letter, so "note@85" is not one; an
  address in brackets such as "jordan@[192.0.2.1]" or "service@[IPv6:2001:db8::1]", a domain written in any script such as "service@école.fr", and "jordan @ samplebank.com" with spaces around the at sign and a real domain, are refused too); a phone-shaped number (any Unicode decimal digit counts as its ASCII digit, any dash
  as a separator): 10 to 15 digits in a run that is one long group, starts with a plus, has a bracketed area code, or is at most five groups ending in a
  group of four digits or more, or the seven-digit 3-4 form. "Branches 101 102 103 104 105 are closing" is not a phone number.
- *Needs the flag, never refused:* "at ... dot ..." forms, digits written as words, ten to fifteen digits in groups of four or fewer that are not
  phone-shaped ("555 867 53 09", "5 5 5 8 6 7 5 3 0 9"; a space, `_ · − ~ : | \ ・` and the usual marks all count as separators; the message says it looks
  like a phone number written out; "Branches 101 102 103 104 105 are closing" is stored with the flag), a street address (a number, capitalised words and a capitalised
  street word) and a PO box. "They own 3 strip centers on Main Street" stores freely; "the hotel at 450 Main Street" needs the flag. A property's
  address is fine; where a person lives is not.
- The strict check (`contactDetail`) stays for the name fields (`--by`) and the people directory. The message says a business address or number
  belongs on the account, and that a loan, ticket or reference number does not belong in an item.

**Stored only with `--not-personal`** (API `notPersonal: true`; recorded on the item as `notPersonal: { by, at, about }`): **every** word-list hit,
a name on file written as a name, an honorific and a name, reported speech by a named person, and a quotation of six words or more. The message says
what was matched and why it may be personal, and what to do: reword it if it is about a person; add `--not-personal` if it is about the bank's
business. The flag is the principal's, not the model's, and it makes the item invisible to `knownFor`. Nothing here is impossible to store.

- `knowledge.confirm`: words and phrases about a person's life, wherever they are (wife, husband, chemo, surgery, mental health, treatment for,
  diagnosis, on leave for, had a baby, union member, Christian, Baptist, Ramadan, GOP, dialysis, "her ex", "friend of", "personal bankruptcy",
  ...). A plural, "s" or "'s" after a word counts as it; a term ending in `*` matches any ending.
- `knowledge.confirmWithCue`: words that are usually business (hospital, church, funeral, rehab, child, son, daughter, mother, sick, lives,
  recovering from, "a democrat", "voted for", ...), flagged only when a **personal cue** is in the same sentence or the one before it
  (`knowledge.personalCues`: he, she, him, his, her, hers, they, them, their, "contact", and the role nouns of the title vocabulary: CCO, CFO,
  president, officer, lender, head, ...), or the sentence opens with a bare verb with no subject (`knowledge.cueVerbs`: "Goes to temple").
- `knowledge.ordinaryPhrases` (standing trade terms: "surgery center", "credit union", "funeral home", "child care", "family office", "hospital
  loan", "senior living", ...) are taken out of the text before any list is looked at, longest first. A sentence that is only an example of
  wording is not a trade term and does not go there.
- Before the lists are matched the text is folded: accents and the letters of the guard's fold table are plain letters, Cyrillic and Greek
  look-alikes are Latin ("cáncer", "dıvorce", "ѡife", "ϲhemo"), marks inside words and spaces inside long words are allowed ("husb-and", "h u s b a n
  d").
- Every key of both lists is checked, any category name may be added, and the five original categories are required in `confirm`.

**How well it works, said plainly.** Words the lists do not know are stored without the flag. On the reviewer's 54 sensitive texts, after the terms
the review pointed at were added, none was stored without the flag; on 30 fresh sentences written in different words, 14 were (a therapist, a
veteran with PTSD, a sister who is a senator, "drinks too much", a lake house). That second number is the honest one, and it will never be zero.
A principal still reads every item. Of the reviewer's 51 ordinary banking texts, none is refused and none needs the flag.

## What is switched off, and why

`tenure` and `public_statement` describe a named person from public sources. Rule B.6.5 item 2, as worded, keeps only a name, a sourced role
and a business address. They stay off (`enabled: false`, marked `[CONFIRM]`; the code refuses them, and refuses a rule file that turns one on
with the marker still in it) until a principal and counsel decide. They still list `public` as a source, to say what they would need; the
validator allows that only while they are off.

The seats list is **not** marked `[CONFIRM]`: a seat id is a label for a job at a bank, never data about anyone, and the list is used as
shipped. `seatsNote` says it is a PLACEHOLDER a principal may edit, and why it carries no marker.

## A deletion request

`outbound account forget-person` **needs a name** (`--name`) for anyone who is not the person on the account now: an address alone stops before
anything is changed, whether or not a book exists. Then it walks **every book**, and **deletes whole items; it never rewrites text inside one**
(an item about a person with the name cut out is still about that person):

- **the account it is run for, when the forgotten person is its current person: the book is emptied** (the seat and every item).
- **at their bank** (an account of the same institution, an account that holds them now, or one that no longer exists), an item goes if (i) it
  carries their stamp in any form (all the name tokens, first and last only, an earlier form of the stamp), or (ii) it **names them**: a free-text
  field (text, title, quote) holds a token of their name written as a name (capitalised or in capitals, with or without a possessive; letters with
  accents and the fold table's letters found as written or folded), or dotted initials ("J.S.", "J. S."). When the name has a comma and only title
  words after it, only the part before the comma is the name. **Not deleted:** an item that matches on first and last name only and carries the
  stamp of that account's CURRENT person, who is someone else (the account is returned for a look). An item with no stamp goes from the book of the
  account it is run for and of an account that holds them now. When the person was a **former** person of the run account, every item of that
  account's book that is not the current person's goes too, so an earlier spelling is not missed.
- **at another institution**: nothing is deleted (the same name may be someone else); a book with a matching stamp is returned in the result
  (`contactbookReview`), and the command prints one plain line telling the principal to look at it.
- **a book that is not valid JSON or not a book**: at an account of their bank it is replaced by an empty book and reported
  (`contactbookDamaged`); at any other account, or when no account record exists for the file, it is skipped and reported
  (`contactbookSkipped`). It never stops the request, which finishes every other store; the command says which books could not be handled.

The result and the command's lines give counts per account (removed by stamp, removed because they named the person), never text. The document is
not deleted (it cannot be, inside a unit of work); it keeps its `nextId` and gains the date in `forgotten`. Bare initials without dots ("JS") are
not recognised anywhere. A name that is also an ordinary word deletes more than it should (an item with "Sample-size" goes, whole): the deletion errs
toward deleting.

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

`knownFor` is read by nothing but the book's own code and the principals' screens. **The first model-facing reader must not be added before free
text has a further check**: a person who is not on file cannot be recognised by name, nicknames ("Jordy"), initials and words quoted without
quotation marks pass the checks above, and the personal-wording lists are English and incomplete. The checks are a floor for what a principal reads,
not a screen for what a model sees. `test/contactbook-handoff.test.mjs` has a **tripwire**: it walks every file under `src/` and fails when any
file other than `contactbook.mjs` and `forget.mjs` imports the book's module (a static import, a dynamic import or a re-export), or when a
model-facing file names the book at all. It is a tripwire, not the wall. **The wall is `LOADS`** (`src/uow.mjs`): no model-facing action's load list
can read `contactbook/`. Everything else imports the checks from `src/contactcheck.mjs`.

## What later phases will add

2. The call-notes extractor proposes items. **The proposals stay with the call** (`calls/`), like the extractor's other output, and reach the
   book only when a principal confirms them (`addItem` with `status: 'proposed'` then `confirmItem`, or `addItem` with the principal's name).
   So the model-facing notes step never loads the book, and the book's loads are not widened for it.
3. Call prep reads confirmed items (`knownFor`) and says what is still unknown (`unknownKinds`). Phase 3 will change the hand-off test,
   deliberately, in the same commit.
4. A dated next-step suggestion computed in code from the open commitments and next steps (`knownFor` leaves done ones out).

The shape above (the person stamp, `nextId`, the dated `forgotten`, `done`, the `(proposalId, index)` pair, edits at confirmation) is what
those phases need, so the document does not change again for them.

## Known limits

- Personal wording the lists do not know is stored without the flag.
- Items stored with the flag, and items that name a person on file, never reach `knownFor`; nothing in the book reaches a model yet.
- Bare initials ("JS") and nicknames ("Jordy") are not recognised, in the checks or in a deletion request.
- A person who is not on file cannot be recognised by name; only an honorific, reported speech and a long quotation catch a stranger's name.
- A sentence-initial word that is also a name on file ("Will the bank sell ...", "May 2026" with a Will or a May on file) needs the flag.
- A title typed into the name field of an account ("Jordan Sample, Chief Credit Officer") is read as a name, the title words after a comma are
  not made names, but the stamp (`personKeys`) still uses every word. A title such as "Partner of the owner" or a quoted title is accepted.
- A credential the honorific set does not know ("MBA", "MAI") is part of the name when written with no comma or after a one-word left side.
- Correcting a name on an account makes earlier items read as from a previous contact (the stamp is of the name words); there is no re-stamp.
- A rule file that is not valid JSON stops every command at `loadRules()`; the message names the file.
- Two writes at the same moment can lose one (`saveBook` is a plain write); two single-kind items observed on the same day are ordered by when
  they were recorded.
- A deletion request looks for the first initial (or the first name) with the last word of the name only inside a page address (an http or https
  address in a text or a field), on each path segment, never in free text. With a separator ("j-sample", "sample_j", "j.sample") it counts anywhere
  in the address; with none ("jsample", "samplej") only when the segment sits directly under a people section (team, people, staff, leadership,
  bios, profile, authors, lenders, ...; not "about", "board" or "management", which hold ordinary pages), so "/wealth/trust" stays when "Tim Rust" is forgotten and "/team/trust" does not.
  Trailing marks (`. , ; : ! ? ) ] } ' "`) are not read as part of the address. The pair is the first and last word as typed. With a comma it depends: nothing after it once known credentials are dropped ("Jordan Sample, PhD") reads as written; one word before it and some after ("Sample, Jordan A.") is the first word after it with the word before it, unless that word is a title or credential; two or more words before it and a word after ("Jordan Sample, CCO", "Sample-Example, Jordan") can be read two ways, so that spelling gets no initial forms (the full name is still found, and so are its other spellings on file). The surname's initial with the first name ("s-jordan") is never read. A surname-first spelling with no comma ("Sample Jordan") is read as written, so it relies on the natural spelling being on file. A request typed with one spelling also finds the other spellings of the same person already on
  file (account, contacts, network, people records) when every word of that spelling is already a word of the typed name (accents, order and a comma do
  not matter; a second-script part, a middle name or any extra word makes it someone else); a middle name, "J. Sample" in free text and full-width text are not looked for.
- Only double and typographic quotation marks are recognised as a quotation; a single-quoted quotation is not.
- English only.

## Decisions for a principal and counsel

1. **The reading of B.6.5 itself.** Is a role at the bank, a decision process and the firm's own dealings, recorded against an account whose
   person is named, within items 2 and 4? Decision D13 and open question 25 in `docs/listening-sources.md`.
2. **Whether `tenure` and `public_statement` may ever be turned on.**
3. The seats, the expiry periods, the horizon, the title words, the regulators and the `confirm` and `confirmWithCue` words in `contacts.json` are placeholders to review.
4. Whether the items of a former contact should be kept for the record at all, or removed when the person is replaced (today they are kept,
   apart and unused, and removed by a deletion request).
