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
{ accountId, seat: { id, person, setBy, setAt } | null,
  items: [ { id, kind, text, seat, [seatRef | title], [who], [byDate], source, observedOn, expiresOn, person, status, ... } ],
  nextId, forgotten?: [ "YYYY-MM-DD", ... ] }
```

- **`person`** stamps the seat and every item: a hash of the person's normalised name at the institution (the account's key, or its name),
  built the way a suppression entry identifies a person (`personHashes` in `src/guard.mjs`). The name is not stored. It says whose dealings
  the seat and the item came from.
- **`nextId`** is a counter that survives a deletion, so an id (`i7`) is never given to a different item.
- **`forgotten`** is a list of the dates on which a deletion request removed something from the book. Never a name. Readers only show it.
- **Status:** proposed, confirmed, rejected, withdrawn, superseded or done.

### The person stamp, and what is "current"

Only what is stamped with the account's **current** person counts. `knownFor`, `unknownKinds`, the bank roster, confirming an item and
closing one all compare the stamp with the key of the person now on the account. An account with no person has nothing current. When a new
person is named on an account (`accounts.setPerson`: "nothing of the last one carries over"):

- the seat and the items of the last person are **not shown as held and not used**; the new person starts with no seat and no items;
- `contactbook show` lists them in a separate section, "From dealings with a previous contact: kept for the record, not used", without any
  name (none is stored);
- a proposed item from the last person cannot be confirmed for the new one; a single kind's confirmed item of the last person is neither
  superseded by the new person's nor blocks it.

A document written by the first version (`b0fbae3`) has no stamp. An unstamped seat or item belongs to nobody current: it is not used, and it
is shown in the previous-contact section. There is no live data, so there is no migration; a new item is stamped and ids carry on.

The stamp is a hash of a name, so, as with the suppression list, someone who already has a name and a bank can test a guess. It is not a
disclosure to anyone who lacks the data folder, and it is removed with the item.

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
- **A job title** (`other_decider_seat`): must contain a job word (`knowledge.titleWords` plus the seats' `titleKeywords`), and may not equal
  or contain the name of any account's person at the same bank (in any order). A refusal does not repeat the name.
- **Ids:** an item's id comes from `nextId`, never reused, even after a deletion empties the book.
- **Duplicates:** a proposed item carries `source.proposalId` and `source.index` (its place in the proposal); the same pair is never stored
  twice, whatever became of the first (a rejected one is not proposed again).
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
  address; the channel), not the principals' names, not the person key. It filters to kinds that are enabled in the rules passed, which are
  checked first. `test/contactbook-handoff.test.mjs` proves the projection holds nothing else.
- `unknownKinds({ dir, id, today, rules })` lists the enabled kinds with nothing current and open: id and label.
- `principalView({ dir, id, rules, today })` is the full reader for a principal's screen: everything, with state, split into the current
  person's and a former contact's. Not for a model.

## The personal-life check

Before anything is stored, the text, a job title and a quote are checked, and again when a principal confirms. A principal's name (`--by`)
and a proposer's id are checked too: a name field may hold no email address, phone number or street address, and `proposedBy` must be an id.

The text is **normalised** first: NFKC (full-width letters, digits and the full-width at sign become ordinary), invisible format characters
removed (zero-width space, soft hyphen), the Cyrillic and Greek letters that look like Latin ones folded, and a second pass with marks
inside words taken out ("husb-and"). Then:

- **Email:** an address, one with no dot in the domain, and the spelled-out forms ("jordan at acmebank dot test", with brackets).
- **Phone:** runs of digits with spaces, dots, dashes, slashes or brackets between them, of 10 to 15 digits, and the 7-digit form
  ("555 0100"). Dates (2026-12-01, 12/09/2026), dollar amounts, numbers with thousands separators and lists of years do not count, and a loan
  count or an amount under 10 digits passes. A long unbroken number of 10 or more digits (a loan number) is refused: reword it.
- **Address:** a number, up to four words and a street word (Street, Avenue, Road, Boulevard, Terrace, Circle, Parkway, Highway; and
  Drive, Lane, Court, Way, Place, Trail, Square and their abbreviations when the words around them are capitalised, so "30 days on the way"
  and "12 loans in place" pass), and a PO box.
- **Categories:** every key under `knowledge.refuse` is checked, whole words and phrases, any case. The shipped categories are family
  (spouse, children and kids, parents, death and funerals, pregnancy and leave), health (conditions, treatment, "their health"), home,
  religion (terms and religions named, "devout"), politics, orientation, ethnicity, immigration, union membership and personal relationships
  ("friend of", "close friend"). A new category is added to the file with a list, and is used at once; the validator accepts any lowercase
  name with a non-empty word list and still requires the five original categories.

A refusal names the category and the one matched word or phrase, and nothing refused is stored anywhere (the audit log holds ids and codes).

**Decisions where the rule left room.** Bare `home`, `health` and `family` still pass, so `home office`, `health of the portfolio` and `family
office` are accepted; so are `parent bank` (only `parents` and `his/her/their parent` are listed), `credit union` (only `union member`,
`union membership`, `trade union` and the like are) and `church loans`. Possessive phrases are listed for `his`, `her` and `their`. "Friend of"
**is** in the lists (relationships): who knows whom is a profile of a person built from what was said, and the firm's dealings can be
described without it. A business remark still passes ("The president has final say on any sale").

**Its limits.** It is a floor, and a principal still reads every item. It cannot read a sentence: spelled-out digits ("five five five"),
a number written as words, a euphemism ("going through a separation"), an age, retirement plans, a club, a politician's name, "mass" or any
reference by implication pass. It reads a listed word in a business use as personal ("hospital loans" is refused; reword it). It does not
read the quote's meaning, only its words. Names of other people in the text are not detected (a job title is the only field checked
against the bank's people).

## What is switched off, and why

`tenure` and `public_statement` describe a named person from public sources. Rule B.6.5 item 2, as worded, keeps only a name, a sourced role
and a business address. They stay off (`enabled: false`, marked `[CONFIRM]`; the code refuses them, and refuses a rule file that turns one on
with the marker still in it) until a principal and counsel decide. They still list `public` as a source, to say what they would need; the
validator allows that only while they are off.

The seats list is **not** marked `[CONFIRM]`: a seat id is a label for a job at a bank, never data about anyone, and the list is used as
shipped. `seatsNote` says it is a PLACEHOLDER a principal may edit, and why it carries no marker.

## A deletion request

`outbound account forget-person` removes, **in every book at the person's bank**, the seat and every item stamped with their key, whether or
not they are still the account's person. It does so by the key of their name at each name the bank goes by, so a person who has left the
account is fully removed by a later request (give `--name` and `--email`). In the book of an account that holds them now, what carries no
stamp (an old document) goes too. What remains is redacted for their name, address and phone as in the calls and the drafts (their own bank's
books; elsewhere only their address and phone). The document is not deleted (it cannot be, inside a unit of work); it keeps its `nextId` and
gains the date in `forgotten`. A book where nothing carried their key and nothing mentioned them is left alone.

The deletion leaves a suppression entry. No seat or item can be recorded for a suppressed person, and the person cannot be named on an account
again; if one were forced on the account, the book would still refuse (`test/contactbook-review.test.mjs`).

## Where it can and cannot be read

`contactbook/` is in the load list of the book's own two actions and of a deletion request, and of nothing else. A change loads `accounts/`
(to see the bank's other people for the job-title check), `suppression.json` and the one account's book, never another account's book. No
model-facing action (research, drafting, call prep, the call notes and extract, the call desk, the sweep) can read it, and no model-facing
source file names it (`test/contactbook-handoff.test.mjs`). The platform's path rule (letters, digits, `_ . / -`) already admits
`contactbook/<id>.json`; there is no list of allowed folders.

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
4. Whether the items of a former contact should be kept for the record at all, or removed when the person is replaced (today they are kept,
   apart and unused, and removed by a deletion request).
