# The Detective

Who holds the debt today, and which seat decides.

Code: `src/detective.mjs` (questions, prompt, run, record) and `src/detective-verdict.mjs` (verification and the verdict; pure code).
Tests: `test/detective.test.mjs`. Output: `detective/<leadId>.json` and `detective/<leadId>.md` in the private data directory.

## Why it exists

A lead says "recorded lender: a bank, 2019". That is the lender on the day the loan was recorded. Since then the bank may have
merged, failed, sold the loan, or the loan may sit in a securitization trust run by a special servicer. `resolveOwnershipChain`
(`src/sourcing.mjs`) reasons from what the lead already carries. The Detective does the research step: it looks the lender up in
public records and reports what they show, with the page and the words.

It contacts nobody, sends nothing, and reaches the web only through the model client it is given.

## How a run works

1. **Code works out the open questions** from the deterministic chain: `successor` (merged, failed, renamed), `assignment`
   (assigned, sold, securitized), `servicer`, `loan_status` (released, foreclosed), `holder_identity` (no lender on the lead) and
   `seat`. A question is researched only when the lead carries a name to search by. The rest go straight to the principal.
2. **A model researches only those questions**, from public primary sources, and returns structured claims. Each claim needs a
   URL and a word-for-word quote.
3. **Code checks every claim.** A claim is usable only when all of these hold:
   - the quote is in the text really fetched from that URL in this run;
   - the page names the institution the claim is about, and that institution is on the lead or reached by a verified step;
   - the quote names the party the claim names;
   - the support check (a second, cheap model call) says the quote supports the claim.
   A claim that fails is kept in the record, marked `usable: false` with the reason, and counts for nothing. A claim from a blocked
   domain (`models.research.fetchBlockedDomains`) is dropped outright. If the support check does not run, nothing is usable.
4. **Code writes the verdict.** The model never states the holder, the seat, the confidence or the verification state.

## Which record answers which question

| Question | Where it is answered | What a principal pulls if research cannot settle it |
|---|---|---|
| Successor | FDIC BankFind history; the FDIC failed bank list; FFIEC NIC | BankFind history by name and state, or certificate number |
| Assignment | County recorder (assignment of the deed of trust, substitution of trustee); Secretary of State UCC-3; SEC EDGAR | Recorded assignments and UCC-3 filings; the seller's loan sale agreement and allonge |
| Servicer | SEC EDGAR under the trust's filer number: Form 10-D, a later Form 8-K, the pooling and servicing agreement | The trust's latest 10-D and any later 8-K |
| Loan status | County recorder (release, reconveyance, trustee's deed); the trust's 10-D | A current title update |
| Holder identity | County recorder (the deed of trust; a notice of default or sale); court dockets | The deed of trust and every later assignment |
| Seat | The institution's own site; EDGAR for a special servicer | The institution's own description, or one call by a principal |

These lookups were written from general knowledge of the records, not verified against each site. Treat them as the starting list.

## Reading the verdict

- **Holder.** `basis: research` means verified claims moved it from the lead's lender, and `path` shows each step.
  `basis: lead_record` means research found nothing usable and the lead's own name stands.
- **Confidence.** Counted in code from independent verified primary sources that agree on the holder today. A primary source is
  a public record (a government, county or court site) or the institution's own site. Two pages on one site count once.
  `high` = 2 or more, `medium` = 1, `low` = 0, `conflicting` = verified sources disagree. The threshold of 2 is
  `PRIMARY_SOURCES_FOR_HIGH`, marked `[CONFIRM]`.
- **Verification.** One of `OWNERSHIP_VERIFICATION_STATES`. Research raises a bank or fund loan no higher than `inferred`:
  public records show who the lender became, and only the seller's documents prove the note is still held. A securitized loan can
  reach `verified_current` on two independent primary sources plus a verified special servicer. A contradiction lowers it.
- **Seat.** From the capital structure: bank or fund loan → `special_assets`; trust → `servicer`; FDIC receivership → `advisor`.
  No seat is given when sources disagree about the holder, when a release is on record, or when no holder is known.
- **Contradictions.** Listed with both claims and both pages. The Detective does not pick a side.
- **Open questions.** Each names the document to pull. `note_proof` is always open until the lead records a payoff statement or
  an endorsed note.
- **Proposed change to the lead.** The `ownershipInput` fields the verified findings support. Nothing applies it; a principal
  edits the lead.

## People

The Detective does not look for people. A name, email or phone appears only under `contacts`, only when it is a verified
word-for-word quote from the institution's own public page, and always with `status: unconfirmed`. A part the quote does not show
is blanked. An unverified contact claim is stripped before anything is stored. Phone numbers and email addresses inside any other
quote are removed.

"The institution's own site" is decided from the hostname: the distinctive words of the name must appear in it. A bank whose site
is an abbreviation fails that test on purpose. Pass its domain as `institutionDomains` once a principal has confirmed it. A county
recorder on a vendor's domain is passed as `primaryDomains` the same way.

## Cost and settings

The job runs on `models.detective` if a principal adds it to `models.json`, otherwise on `models.research`. The blocked-domain
list always comes from the research job. Usage and `costUsd` (tokens only; search fees are separate) are in the record's `run`.
`dryRun` returns the prompt and the open questions and calls no model. A lead with no name to search by is written up without a
model call, at no cost.

## The improvement loop

With `methods` passed, the record carries `method: { element: "ownership", version }`. When a reply later arrives,
`replyToOwnershipVerdict({ category, text, leadId, methods })` turns it into a **proposed** verdict: `wrong_person` →
`wrong_seat`; "we sold that loan", "paid off", "no longer hold" → `sold_or_paid_off`; "not our loan", "wrong bank" →
`wrong_holder`. It records nothing. A principal reads the reply and runs `outbound improve record`. An interested reply proposes
nothing, because a first touch names no loan and interest does not prove the holder was right.
