# Conversations: what happens after a lender replies

Code: `src/conversations.mjs`, `src/conversation-stages.mjs`. Rules: `conversation-playbook.json`. Tests: `test/conversations.test.mjs`.
No network. A model is optional and only sorts; it never writes.

Before this, a reply was detected, sorted and it stopped the sequence (`src/mailbox.mjs`, `src/guard.mjs`), and then the principal
was on their own. This gives the principal a **coaching card** for each reply: what they said, what it likely means, what to do, a
suggested reply where one is right, the documents to ask for, and what never to say.

**Nothing here sends, and nothing here creates a Gmail draft.** After a reply the automated sequence is over; any answer is the
principal's own message, sent by them from the existing thread. The card is a suggestion.

## The rules, by reply category

| Sorted as | What the card does | Draft? |
|---|---|---|
| `opt_out` | The account is closed and the person suppressed. | **Never** |
| `bounce` | The address is dead. A principal confirms the contact from a recorded source. | **Never** |
| `out_of_office` | Wait. A revisit date: the stated return date plus 2 days, or 7 days after the auto-reply. | No |
| `not_now` | No message now. A dated revisit: 90 days, or two weeks into the next quarter if they said "next quarter". | No |
| `wrong_person` | A short thank-you asking who handles loan sales. Never a guessed name. Proposes an `ownership` verdict (`wrong_seat`). | Yes |
| `interested` | The confidentiality agreement, then the data room, then the documents. | Yes |
| `reply` (unsorted) | An objection the rules recognize gets its entry. Anything else: **no draft and no guess**; read it yourself. | Only for a recognized objection |

Three things close an account whatever the reply says: an opt-out or bounce category, an opt-out or bounce anywhere in the account's
touch log, or a suppression entry that covers the person, address, domain or institution. A warm reply after an opt-out is still closed.

A card is refused outright if no reply, meeting or handoff is recorded for the account: this is not a way to write a second cold touch.

## The objections

`conversation-playbook.json` holds one entry each for: "we don't sell loans", "send me your proof of funds", "we'd need an NDA
first", "what's your pricing", "we are working it out with the borrower", "talk to our broker/advisor", "not now, maybe next
quarter", "is this a borrower inquiry?", and "that loan paid off / was sold". Each entry has:

- `lenderMeans`: what a special assets officer, asset manager, broker or lender's counsel usually means by it.
- `goal` and `recommendedAction`: what the reply is for.
- `nextStep`: where on the ladder it points (confidentiality agreement, data room, documents).
- `doNotSay`: added to the house hard stops on the card.
- `templates`: wording per audience (`bank`, `servicer`, `broker`, `counsel`). A bank reads "loan sale" and "OREO"; a servicer reads
  "note sale" and "REO". An audience an objection does not fit has no template (a broker told "talk to our broker"), and the card says
  `NO_TEMPLATE` instead of borrowing another audience's words.
- `keywords`: the patterns the rule matcher reads.
- `categories`: the sorted categories in which the objection may drive the card.

House hard stops on every card: no price before documents; no borrower, guarantor, brand or property contact; nothing about the firm
outside the approved claims; no property, borrower or loan name before a confidentiality agreement; never guess who decides; no
deadline or pressure; nothing from the private relationship network.

**Proof of funds, for a bank or counsel.** `claims.json` approves the proof-of-funds sentence for servicers, funds and brokers only.
So the bank and counsel templates make no statement about funds: they offer a short call and the lender's own questionnaire. If the
owner approves a claim for banks, add its id to those templates' `claimIds`.

### Matching a reply to an entry

`classifyObjection` is rules only. One objection matched: that entry. Two or more: `unknown`, with both named as candidates, because
choosing would be a guess; the principal names one (`--objection`). None: the category's own entry, or `unknown` for a plain reply.

`classifyObjectionWithModel` is optional (proposed models.json job `objectionSort`, low effort). The rules run first and win. The model
is asked only when they could not place the reply, is offered only the ids that apply (the candidates, or the objections for that
category) plus `unknown`, and any answer outside that set is thrown away. It is never asked about an opt-out, bounce or auto-reply.
Its answer feeds `planResponse` as `reply.objection`, where every rule above still applies.

## What a draft must pass

The draft is built from the playbook template, approved claims (`{{claim:id}}`, inserted by code) and one sector phrase for the
documents. Nothing from the lead, the account's facts or the lender's reply is an input to the text. Then:

1. `lintOutput` (`src/lint.mjs` via `src/draft.mjs`): the same linter as every other email. No fact is offered to it, so any figure or
   proper name fails. The account's facts are passed as context only, so a context-only fact that leaks is caught.
2. `lintEmailTail`: the fixed opt-out sentence and the sender's street address.
3. `findResponseLeaks`: any digit at all; anything from the lead (`findLeadLeaks`); a capitalized name or a figure from the lender's
   reply; any term the caller marks private.
4. `checkTouch` (`src/guard.mjs`): kill switch, suppression, an asset under NDA named in the text, the sender block, the contact rules.
5. `unconfirmedOrders` (`src/regulatory.mjs`): an order in force that no principal has confirmed.

Anything that fails makes the draft `blocked`, with the codes, and the card says do not use it as written. No rule is loosened.

**One decision to confirm.** The guard's sequence and cadence codes are not held against a reply: `SEQUENCE_STOPPED`,
`SEQUENCE_COMPLETE`, `WRONG_STEP`, `WRONG_CHANNEL`, `NOT_DUE`, `TOO_SOON`, `OTHER_CONTACT_ACTIVE`, and the three caps. They govern the
automated sequence, which the reply ended (the guard's own message: "a principal takes it from here"), and with them every reply
would be blocked by the reply that caused it. The list is named in code (`CADENCE_CODES_NOT_APPLIED`); every other guard code blocks,
including any added later.

A reply's subject is the thread's. The linter refuses "Re:" in a subject it is given, so the card carries a plain subject as a label
and tells the principal to answer in the existing thread.

## What is stored

| Path under the data folder | What |
|---|---|
| `conversations/<account>/<date>-<n>.json` | the card and the suggested text |
| `conversations/<account>/<date>-<n>.md` | the same, to read |
| `conversations/<account>/stages.jsonl` | the stage log: account, stage, date, who |
| `audit.jsonl` | `conversation_card` and `conversation_stage` lines: ids, codes, no text |

Never `drafts/`: approval, the Gmail draft step and the send check read only `drafts/<account>/<step>-<channel>.json`, and a card's
status is `suggestion`, `blocked` or `no_draft`, none of which they act on.

**The lender's words are never stored.** The subject and snippet are read in memory to pick an entry and to check for leaks. "What
they said" on the card is the playbook's own label for the entry. A name the lender gives ("try Morgan in credit admin") is not
carried anywhere; the principal reads it in their mailbox and records the contact through the usual sourced commands.

The suggested text does hold the recipient's first name in the greeting, as every draft does. See "Not built" below.

## The stage tracker

`replied` → `nda_sent` → `nda_signed` → `data_room_open` → `documents_received`, or `stalled` / `declined`. A principal records
each one (`recordStage`); nothing is inferred from mail.

- Only the next stage may follow, with one exception: `nda_signed` may go straight to `documents_received` (a file sent by secure
  transfer, no data room).
- Any open stage may go to `stalled` or `declined`. A stalled thread may wake to whatever its last real stage allowed. `declined` is final.
- A stage cannot be dated in the future or before the stage it follows.
- `threadStatus` shows `possiblyStalled` after `timing.stalledAfterDays` with no new stage. That is a prompt, not a recorded stage.

`conversationResult` maps the history to the improvement-loop result in `methods.json` `elements.conversation.results`:

| History | Result |
|---|---|
| reached `nda_signed`, `data_room_open` or `documents_received` (even if it later stalled or was declined) | `nda_or_data_room` |
| ended `stalled` before a signed agreement | `stalled` |
| ended `declined` before a signed agreement | `declined` |
| still at `replied` or `nda_sent` | none yet |

It returns the `outbound improve record` command; a principal runs it. This module never writes to the improvement ledger.

## The improvement loop

With `methods` given, a card with a draft is tagged `method: { element: 'conversation', version, entry, seat, sector }`, the version
chosen by `methodVersion` on the account id. A challenger wording goes in an entry's `templatesVersions.<version>.<audience>`; where a
challenger has none, the champion's template is used and the card is tagged as the champion.

`wrong_person` and "the loan was sold or paid off" also propose a verdict for the `ownership` element (`wrong_seat`,
`sold_or_paid_off`), again as a command for a principal.

## Placeholders for the owner

Every number in `conversation-playbook.json` `timing` is marked `[CONFIRM]`: 7 days after an auto-reply, 2 days after a stated return,
90 days after "not now", 14 days into the next quarter, 90 days for a workout, 180 for "we do not sell loans", 21 days before a quiet
thread is flagged.

The wording is the house's own, written from `cre-knowledge.json` and the existing claims and terminology rules. It has not been
reviewed by counsel or checked against outside sources.

## Not built

- No command line or web screen yet; the commands are proposed in the build report.
- `src/mailbox.mjs` does not call this. A principal (or the CLI) passes the category, the date and, in memory, the subject and snippet.
- `src/forget.mjs` does not yet clear `conversations/` on a deletion request, `src/uow.mjs` does not load it on the platform, and the
  repository data rule (`test/repo.test.mjs`) does not yet list `conversations/` as a data folder.
- Email only. No call script or LinkedIn reply.
- No wording for the `fund` or `receiver` audiences beyond a receiver using the counsel seat.
- The return date of an auto-reply is given by the principal; it is not read from the message.
