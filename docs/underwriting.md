# Deals and the underwriting calculator

A **deal** is one loan and the property behind it, kept for the firm's principals. The **calculator** works out what the property may be worth, whether its income carries the loan, and, for three ways out of the loan, the highest bid that still meets a target return. It states assumptions; it does not recommend a bid. The page's words are "highest bid that still meets the target return under these assumptions".

**The rule.** Same as `loans/` and `sba504/`: asset and loan detail is for principals only.

- A deal lives in the data folder's `deals/` and the platform database, never in this repository, a log, a job result, an error message or a test.
- Nothing from a deal reaches a message, a draft, a brief, a call script or a model. No model-facing action (research, draft, approve, call prep, call notes, the call desk, the sweep, the triage, scoring, routes, the people directory, the contact book) loads `deals/`. `test/deals-handoff.test.mjs` walks every load list, shows that a widened copy of any of them would fail, scans the source for any other reader, and runs the briefer, drafter and call prep end to end against a deal.
- Nothing here contacts anyone, calls a model or reaches the network.
- Unlevered: returns are before any borrowing. The page says so.

## 1. The record

`deals/<id>.json`, with the id `deal-` and 10 hex digits (random for a deal made by hand; a hash of the row's id for a deal started from a row, so the same row opens the same deal). Each saved run is its own file, `deals/<id>/run-0001.json`, and is never rewritten.

The record is a **closed set of fields** (`src/dealfields.mjs`); an unknown field is refused at every level.

- **Property:** type (hotel, apartments, retail), name (optional), street (optional), city, state, metro, size (keys, units or square feet), year built.
- **Loan:** unpaid balance, total owed today (optional), rate, maturity, payment status, lien position, bank (FDIC certificate), interest-only yes or no.
- **Income:** net operating income (a full year), occupancy, revenue per available room, assessor's value, CMBS valuation.
- **Assumptions for this deal:** an override for any rule-file value, with who and when.

**Every number is a sourced number:** `{ value, source, asOf, rowId }`. The source is public record, the bank's tape, a broker, a CMBS filing, the SBA 504 file or the principal's estimate. `rowId` is the id of the stored row the number was copied from, or none. A copied number that a principal then changes becomes the principal's estimate and keeps the row id as `copiedFrom`.

**There is no field for a borrower, owner, guarantor or any individual, and no notes field.** The only typed text is the property's **name** (what it is called on its sign, never a person's or an owner's), its **street** and its **city**: limited characters, no `@`, no phone-like string, at most 80, 120 and 60 characters. A deletion request blanks a name or street that names the person (section 6).

**How numbers are typed.** A percentage as people write it (`6.5` or `6.5%` is 6.5 percent); dollars with or without commas (`9,000,000`); counts as whole numbers; dates as year-month-day. The form stores decimals (0.065) and dollars to the cent, shows back what it stored (every rate as a percentage with its unit), and refuses anything else with a plain reason.

**The state** comes from the metro for the six metros. A deal elsewhere is allowed with its state typed, but then the state's foreclosure months and legal cost must be given as assumptions for the deal, or the foreclosure exit says it cannot be worked out and why.

**Starting from a row** (by the row's id) copies the row's facts in as inputs, each with its row id:

| Row | Id | Copied | Never copied |
|---|---|---|---|
| County notice | `<source>:<number>` | the property's address, the stated unpaid balance, the metro by county, and from the county's parcel record the type, units and assessor's value | any party's name, the APN, the original principal |
| CMBS loan | `cmbs:<cik>:<asset>` | balance, rate, maturity, payment status, the property's name, city, size, year built, income, occupancy and valuation (with its date) | servicer, originator, trust, commentary |
| SBA 504 loan | `sba504:<hash>` | the first mortgage as approved (flagged: not today's balance), the type and metro | the street (it can be the owner's mailing address), the lender, the brand, any name |

## 2. The rule file

`underwriting.json`. **Every number is a placeholder marked `[CONFIRM]`.** A principal confirms a value by adding its path (such as `capRates.hospitality.base`) to `confirmed`. A run is **provisional** only when it uses a rule-file value that is still unconfirmed. Any value can be changed for one deal on the deal's page; that is the principal's own estimate, recorded with who and when, and is not provisional. A saved run records, for each assumption it used, the rule-file value and the override if any.

Sections: `capRates` and `perUnit` and `reserves` (by type), `crossCheck`, `disagreement`, `currentLoan`, `refinance`, `targetReturn`, `exits` (`dpo`, `modify`, `foreclose`), `states` (months and legal cost, by state), `grid`, `comps`.

## 3. The maths (`src/underwrite.mjs`)

- **Return convention.** An annual rate R, compounded once a year, unlevered. A flow in month m is worth `flow × (1+R)^(−m/12)` at the purchase. The highest bid is the sum of those present values.
- **Time and rates.** Whole months. No day counts: interest is rate/12 a month. Real loans often accrue actual/360 (about 1.4% more); that is not modelled.
- **Rounding.** Everything is computed unrounded; each dollar figure is rounded once, to the cent, half away from zero; ratios to six decimals.
- **Net cash flow (NCF)** = net operating income − size × the yearly reserve.
- **Value three ways, low / base / high.** Income: NCF ÷ (cap + spread), ÷ cap, ÷ (cap − spread). Per unit: size × low, base, high. Cross-check: the assessor's value or the CMBS valuation, whichever is newer and not older than the limit, ± a band. **Base value** is the income base when income is known, else the per-unit base; the cross-check never sets it. A warning shows when two methods differ by more than the limit.
- **Position.** Loan-to-value = unpaid balance ÷ base value (also at the low and high values). Debt service = twelve level payments `P·i/(1−(1+i)^−N)` (interest only: P × rate); coverage = NCF ÷ debt service. **Refinancing test:** the largest new loan = the lower of NCF ÷ (minimum coverage × the new loan's yearly constant) and the maximum loan-to-value × base value; the shortfall is the unpaid balance less that.
- **What is owed.** The deal may carry the bank's payoff figure (balance plus accrued and default interest, advances and fees). Where it does, a payoff or a sale cannot return more than that; where it does not, they are capped at the unpaid balance and the page says the cap ignores accrued and default interest. Bids are always shown as a share of the unpaid balance and of base value.
- **Exits.** Each lists its cash flows, month by month.
  - *Borrower pays off at a discount:* payoff = the lower of what is owed and (share × base value); a cost at the start, a cost on the payoff.
  - *Modify and hold:* interest collected monthly (no more than the property earns), servicing monthly, a cost at the start; at the end the loan is paid off for no more than a new lender would lend and no more than is owed.
  - *Foreclose, take title and sell:* the state's legal cost at the start; holding cost monthly; at the month the state's months plus the selling months, the sale (share × base value) less selling cost, capped at what is owed. Where the sale would exceed what is owed, the page says the result is capped at what is owed.
- **Sensitivity grid.** The foreclose exit's highest bid, cap rate down the page against months to exit across it. Where the sale is capped a higher value only adds holding cost, so the bid is not always lower at a lower cap rate; those cells say they are capped.
- **Missing inputs** give "cannot be worked out: <what is missing>", for that part only. Nothing is guessed.
- **Not modelled:** borrowing, default interest as upside, a probability-weighted blend of exits, income during a foreclosure, growth.

## 4. Comparables (`src/comps.mjs`)

From the stored CMBS loans (`sources/edgar/loans.json`), per metro and property type: the count, and the median and quartiles of implied cap rate, value per key, unit or square foot, occupancy and coverage, with the range of valuation dates. Shown beside the assumptions. The filings' figures are the servicer's last report: valuations are often old, income may not be a full year, a portfolio loan can repeat one valuation. So each measure has its own filter (income above zero, a valuation that is the property's own and recent, a cap rate in a band, occupancy as a share, coverage between 0 and 10), the page says how many properties each filter left out, and a measure with fewer than the minimum shows its count only. Mixed-use properties are not compared.

## 5. Where it lives, and who can read it

The documents table's path rule (`supabase/migrations/20261113180000_platform_foundation.sql`) already accepts `deals/<id>.json` and `deals/<id>/run-0001.json`, so **no migration is needed**. Reading a document is allowed only to an active principal (row-level security, `documents_read`, `using (public.is_principal())`, with every other grant revoked); writing is only through `flush_uow`, which allows an active principal or the service role. No worker job runs on deals.

## 6. Deletion requests

A deal holds no person field, but its name and street are typed text. `forget` loads `deals/` (`LOADS.forget`) and blanks a deal's name or street when the shared matcher finds the person in it (their full name, address or phone, or street address; a surname alone is left, because a deal belongs to no institution). Saved runs hold no text from the deal, so there is nothing else to rewrite. The result counts the deals changed and names none.
