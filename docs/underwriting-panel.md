# The underwriting panel

Two independent model reads of one asset, and a chair that is code.

Code: `src/uw-panel.mjs` (the run, persistence, scoring), `src/uw-panel-reads.mjs` (the two prompts, the reply checks), `src/uw-panel-table.mjs` (the assumption table, the re-runs, the number check), `src/uw-panel-chair.mjs` (the synthesis and the memo). Tests: `test/uw-panel.test.mjs` (fake model clients only).

**The rule.** The panel reads a validated Sourcing Handoff Packet and writes for the firm's principals only. Its output goes to the private data folder, never to the repository, a draft, a brief or an outreach message. It contacts no one. It recommends no bid: a principal decides.

## What existed, and what this adds

The Track 2 engine (`src/analysis.mjs`) works out value, position, three exit bids and a stress matrix from a packet, and `src/ic-memo.mjs` writes a memo from it and can verify that every figure in a text traces to the evaluation. Both are code. What was missing was judgement about the **assumptions**: nobody argued whether the cap rate, the income or the foreclosure timeline was right for this asset. The panel adds that, under three conditions.

## The three conditions

### 1. Independence

- A **sponsor** writes the strongest honest case for buying the note: which resolution paths it relies on (discounted payoff, note sale, modify and hold, foreclosure and REO sale, loan to own) and what protects the basis. A **credit skeptic** writes how the firm loses money, working through a fixed checklist (below).
- Both get the **same** data block: one string built once from the packet and the deterministic evaluation, and hashed (`inputHash`). The block holds labels and code-computed figures. It leaves out the title entity, the holder's name, the asset id and free-text sourcing notes.
- Each has its **own prompt builder** (`buildSponsorPrompt`, `buildSkepticPrompt`), its **own job** in `models.json` (`uwSponsor`, `uwSkeptic`) and its **own injected client** (`clients.sponsor`, `clients.skeptic`), so a principal can run them on different models, and later on different providers.
- Neither builder takes the other's output. Both prompts are built before either model is called. A repair request contains only the reviewer's own failed checks.
- **Audit.** The record and the audit log keep the input hash, each prompt's hash, each repair request's hash and each reply's hash. After the run, everything the code sent to one reviewer is searched for the other's output; a hit, or a differing input hash, blocks **both** reads.

### 2. No model arithmetic

- A reviewer argues assumptions, by **key**, from the assumption table. It returns strict JSON: a stance, challenges `{ assumption, direction, proposedValue, reason, evidenceNeeded }`, risks `{ category, risk, evidenceNeeded }`, questions, and (sponsor) paths.
- `assumption` must be a key in the table. `direction` is `higher`, `lower` or `unsupported`. `proposedValue` is a number or null; it is the reviewer's proposed **input**, never a result. A field the shape does not have (a "resulting bid") is refused, not dropped.
- Every dollar and percent figure in the reviewer's text must be in the allowed set: the evaluation and the packet's facts (`buildAllowedNumberSet` in `src/ic-memo.mjs`) plus the table's own values. One figure outside it makes the read **NOT USABLE**. It gets `maxRepairs` repair attempts (`models.json`, 1 today) and then stays blocked. A blocked read's text never reaches the memo.
- When a reviewer proposes a value, **code** re-runs the engine with that one value changed, on copies of the packet and playbooks, and reports the bids. Code also works out what paying the table's bid would earn if the reviewer is right (bisection on the target return, between -50% and 100% a year). The reviewer states neither.

### 3. The chair does not average

`chairSynthesis` lines the reads up by assumption key.

- **Agreements:** both challenge the same value in the same direction. Shown with both positions and their re-runs.
- **Disagreements:** the reads pull in different directions (`opposed`), or one challenges a value the other left alone (`one_sided`; the silent reviewer is taken to hold the table value). Each has an id (`d-<key>`), both positions, the code-computed bid under each, and **the document that would settle it**.
- **Bid range:** the lowest and highest bid across the table run, every single-value re-run and each reviewer's whole case (all its proposed values together), each end labelled with the scenario it came from, plus a range per exit. It is a range. No midpoint is computed, stored or printed.
- **For a principal to decide:** hard stops, a missing read, an unverified holder chain, one line per disagreement, each value both reads doubt, and the provisional flag.
- **Fail closed.** With one usable read, or none, the memo is still written, says **A READ IS MISSING**, lists the surviving read's challenges as untested, and gives **no bid range**. A hard kill-switch also withholds the range.
- **Optional prose.** If `clients.chair` and a `uwChair` job are given, a model writes a short connecting note over the finished synthesis. It is number-checked against the allowed set plus the code re-runs, and dropped if it fails. The memo is complete without it.

## The assumption table and the settling documents

`panelAssumptionTable({ packet, playbooks, evaluation })`. Assumptions come from `analysis-playbooks.json` for the packet's sector and state; inputs are packet facts; conditions are read, never re-run.

| Key(s) | Settled by |
|---|---|
| `capRate`, `capSpread` | a current appraisal plus closed sales comps (trades, not asking prices) |
| `perUnitLow`, `perUnitBase`, `perUnitHigh` | closed sales comps per key, unit or square foot |
| `reservePerSize` | a property condition assessment and the capex budget (hotel: the brand's PIP) |
| `refiRate`, `refiAmortYears`, `refiMinDscr`, `refiMaxLtv` | written lender quotes or term sheets |
| `currentAmortYears` | the note and loan agreement |
| `targetReturn` | no document: the principals' own hurdle |
| `dpoPayoffPct`, `dpoMonths` | the borrower's and guarantor's financial statements; a refinance or sale term sheet |
| `dpoFixedCost`, `dpoCostPct`, `modFixedCost`, `fcStateLegal` | counsel's written fee estimate |
| `modHoldMonths`, `modRate` | a modification term sheet tested against the T-12 |
| `modServicingPct` | the servicer's fee schedule |
| `fcSalePct`, `fcMarketingMonths`, `fcSellPct` | a broker opinion of value and listing proposal |
| `fcCarryPct` | tax bills, an insurance quote, the operating budget |
| `fcStateMonths` | counsel's foreclosure memo: sale type, redemption, and the delay a bankruptcy or receivership adds |
| `noi` (input) | the T-12 tied to the current rent roll (hotel: P&L and STR report) |
| `loanBalance` (input) | the payoff statement and payment history |
| `totalOwed` (input) | an itemised payoff letter: default interest, advances, fees |
| `lienPosition` (condition) | a title commitment with a date-down, a tax certificate, UCC and judgment searches |
| `holderChain` (condition) | the original note with endorsements, and the recorded assignments |

A proposed value is bounds-checked before any re-run: a share is a decimal below 1 (0.095, not 9.5), months and years are whole numbers, a ratio sits between 1 and 3, and the direction must match the side of the table value it falls on. The bounds are named constants in `src/uw-panel-table.mjs`, marked `[CONFIRM]`.

## The skeptic's checklist

The skeptic works every line; the sponsor uses the same categories for what would break its own case. `SKEPTIC_CHECKLIST` in `src/uw-panel-reads.mjs`:

title and lien priority · taxes that prime the mortgage · standing to enforce the note · borrower bankruptcy · receivership · foreclosure timeline · environmental · capex and PIP · franchise and management · tenants and rollover · income quality · what is really owed (advances, default interest, fees) · litigation · loan documents · other.

The list was checked against published loan-purchase diligence checklists and hotel-lending notes from law firms (see Sources). It is a prompt checklist, not legal advice; counsel's memo is the settling document for every legal line.

## Running it

```js
runPanel({ dir, dealId, packet, clients: { sponsor, skeptic, chair? }, models, playbooks, metros, rules, methods, now, dryRun })
```

- Refuses a packet the engine refuses, before any model is called. Refuses a data folder inside the repository.
- `dryRun: true` returns both prompts, their hashes and the table. It calls no model and writes nothing.
- Writes `panel/<dealId>/<date>.json` and `.md` under `dir`. A second run the same day is `<date>-02`; nothing is overwritten.
- Records `usage` and `costUsd` per reviewer (each priced on its own job's model), and one `uw_panel` line in `audit.jsonl` (status, hashes, cost; no model text).
- Tags `method: { element: 'underwriting', version }` from `methods.json`; `methods: null` leaves the run untagged.

## Scoring the reviewers

When the settling document arrives, a principal records it:

```js
recordResolution({ dir, dealId, disagreementId, settledBy, favored: 'sponsor' | 'skeptic' | 'neither', by })
tallyResolutions({ dir, since })
```

Each line in `panel/resolutions.jsonl` holds the deal, the run, the disagreement, the assumption, who raised it, each reviewer's model, the method version, the document and whom it favoured. The last record for a disagreement stands. The tally gives, per reviewer, how many disagreements it raised and how many the document upheld or overruled, and a breakdown by assumption. That is the evidence for changing a reviewer's model or prompt, or a table default. As everywhere in the improvement loop, the code reports; a principal changes the configuration.

## Limits

- The number check reads dollar and percent figures. A bare count ("eighteen months", "14 months") is not checked. A reviewer can therefore state a duration in prose; it still cannot move a bid, because only `proposedValue` reaches the arithmetic.
- A re-run changes the values a reviewer proposed and nothing else. A risk with no table key (an environmental condition, a PIP not yet estimated) is listed with the evidence it needs; it is not priced.
- The implied return is the engine's own unlevered convention, solved numerically; it inherits every simplification of the engine.
- "One-sided" disagreements treat silence as holding the table value. A reviewer that never looked at a value is indistinguishable from one that accepted it.
- Independence is enforced on what this code sends. Two reviewers on the same underlying model can still share blind spots; pointing the two jobs at different models is the owner's lever.
- Packet facts reach a model here, as they already can through `buildIcMemoPrompt`. Names are held back, but a principal should treat a panel run as sending the asset's figures to the model provider.

## Sources

Found by two web searches on 2026-12-10 and used to sanity-check the skeptic's checklist and the resolution paths. Only the search summaries were read, not each page in full, so treat these as pointers for counsel, not as verified citations:

- Gravel2Gavel, "Acquiring Distressed Commercial Mortgage Loans: A Diligence Checklist" — https://www.gravel2gavel.com/acquiring-distressed-commercial-mortgage-loans-diligence-checklist/
- Proskauer, "Real Estate Loan Acquisitions: A Guide for Purchasers" — https://www.proskauer.com/alert/real-estate-loan-acquisitions-a-guide-for-purchasers
- Hunton, "Loan Purchase Due Diligence Transaction Checklist" — https://hunton.com/media/publication/73121_loan-purchase-due-diligence-transaction-checklist.pdf
- Shutts, "Buying Distressed Debt to Get the Underlying Property" — https://www.shutts.com/business-and-legal-insights/buying-distressed-debt-to-get-the-underlying-property
- Holland & Knight, "Foreclosures of Hotels: Branding and Management Issues" — https://www.hklaw.com/en/insights/publications/2010/11/foreclosures-of-hotels-branding-and-management-iss
- Goulston & Storrs, "Franchise Agreements and Loans: The Comfort Letter and Beyond" — https://www.goulstonstorrs.com/content/uploads/pdf/publication/franchise-agreements-and-loans-the-comfort-letter-and-beyond.pdf
