# The contact book

Phase 1 of a feature that makes each interaction with a bank teach the tool more about the bank's contact. This phase is the store only: a
principal records what was learned, by hand, and can take it back. No model reads or writes it. Code: `src/contactbook.mjs`. Rules:
`contacts.json` (`seats`, `knowledge`; every value a placeholder). Command: `outbound contactbook ...`.

## What it is for

Each account has at most one person. What the firm learns in dealings with that person (who else at the bank takes part in a sale, how the
bank decides, what it cannot do, what each side promised) used to stay in a single call's outcomes. The contact book keeps it, per account,
with its source and a date after which it stops counting.

## The reading of rule B.6.5 it rests on

The pipeline keeps only a name, a sourced role at the institution and a verified business address (item 2), infers or stores nothing
sensitive about anyone (item 4), keeps nothing after a deletion request (item 6) and sends no personal data from a new source to a model
(item 8). So an item describes **the seat** (the job at the bank), **how the bank decides**, and **the firm's own dealings with the bank**.
It never describes the person's life. This is a reading of the rule, and it is a decision for a principal and counsel (below).

## What an item is

One document per account, `contactbook/<accountId>.json` in the private data folder, never in this repository. It holds the account's seat
(one of the six in `contacts.json`, set by a principal) and a list of items. Each item has a kind, a short text (400 characters at most), the
seat held at the time, a source, the date observed, the date it stops counting, and a status: proposed, confirmed, rejected, withdrawn or
superseded.

- **Kinds** (a closed set): `role`, `decision_process`, `other_decider_seat` (another seat from the list, or a short job title; never a name),
  `constraint`, `channel_or_timing` (business channels only), `commitment` (who: us or them; by date) and `next_step` (by date).
  `tenure` and `public_statement` are listed and switched off.
- **Sources:** `interaction` (a call, meeting or email, with its date) for every kind; `public` (an https page, a quote and the date it was
  read) for `role` only. A page on a site in `models.json` `research.fetchBlockedDomains` (LinkedIn, social sites, people-data brokers) is
  refused.
- **Expiry:** a year after it was observed (180 days for how to approach the seat); a commitment 30 days, and a next step 14 days, after its
  date. All placeholders. Expiry is worked out when an item is read. Nothing rewrites the document, and an expired item is kept, only no
  longer known.
- **Single kinds** (`role`, `decision_process`, `channel_or_timing`, `next_step`): a newer confirmed item replaces the earlier one, which is
  kept as superseded and names its replacement. An older item than the one already confirmed is refused. Withdrawing a confirmed item does
  not bring an earlier one back.
- **By hand** an item is confirmed by the principal who records it. A later phase will add items as `proposed` (with the proposal it came
  from and the words it rests on), and a principal confirms or rejects each. Only a confirmed, unexpired item is "known" (`knownFor`, the one
  reader later phases use).

## The personal-life check

Before anything is stored, the text, a job title and a quote are checked. An email address, a phone number, a street address, or a whole word
or phrase from the `refuse` lists (family, health, home, religion, politics) refuses the item, with a plain reason that names the category
and repeats at most the one matched word. Refused text is stored nowhere, not even in the audit log (which holds ids and codes only).

It is a floor, not a guarantee. It is short, matches whole words without regard to case, and cannot understand a sentence. Ordinary business
words are left off the lists on purpose (`home office`, `health of the portfolio`, `family office`, `church loans` all pass), so some
personal remarks will pass, and some business remarks that use a listed word (`hospital loans`) are refused and must be reworded. A principal
still reads every item before it is confirmed.

## What is switched off, and why

`tenure` and `public_statement` describe a named person from public sources. Rule B.6.5 item 2, as worded, keeps only a name, a sourced role
and a business address. They stay off (`enabled: false`, marked `[CONFIRM]`; the code refuses them, and refuses a rule file that turns one on
with the marker still in it) until a principal and counsel decide.

## A deletion request

`outbound account forget-person` empties the book of every account whose person is forgotten (the seat and the items came from dealings with them): the
document becomes an empty record with the date. A document cannot be deleted inside a unit of work, so it is emptied, as a draft is. In every
other book, their name is redacted as in the calls and the drafts (their own bank's books; elsewhere only their address and phone). The
deletion leaves a suppression entry, and no seat or item can be recorded for a suppressed person, or for an account with no person.

## Where it can and cannot be read

`contactbook/` is in the load list of the book's own two actions and of a deletion request, and of nothing else. No model-facing action
(research, drafting, call prep, the call notes and extract, the call desk, the sweep) can read it, and no model-facing source file names it
(`test/contactbook-handoff.test.mjs`). The platform's path rule (letters, digits, `_ . / -`) already admits `contactbook/<id>.json`; there
is no list of allowed folders.

## What later phases will add

2. The call-notes extractor proposes items (`addItem` with `status: 'proposed'`); a principal confirms each.
3. Call prep reads confirmed items (`knownFor`) and says what is still unknown (`unknownKinds`).
4. A dated next-step suggestion computed in code from the dates.

None of these changes the shape of the document. Phase 3 will change the hand-off test, deliberately, in the same commit.

## Decisions for a principal and counsel

1. **The reading of B.6.5 itself.** Is a role at the bank, a decision process and the firm's own dealings, recorded against an account whose
   person is named, within items 2 and 4? Decision D13 and open question 25 in `docs/listening-sources.md`.
2. **Whether `tenure` and `public_statement` may ever be turned on.**
3. The seats, the expiry periods and the `refuse` words in `contacts.json` are placeholders to review.
4. When an account's person is replaced, the book is not cleared (the items describe the seat, and each remembers the seat it was recorded
   under). Whether a new person should start a clean book.
