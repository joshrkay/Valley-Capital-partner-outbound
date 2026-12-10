# Deals and the underwriting calculator

A **deal** is one loan and the property behind it, kept for the firm's principals. The **calculator** works out what the property may be worth, whether its income carries the loan, and, for three ways out of the loan, the highest bid that still meets a target return. It states assumptions; it does not recommend a bid. The page's words are "highest bid that still meets the target return under these assumptions".

**The rule.** Same as `loans/` and `sba504/`: asset and loan detail is for principals only.

- A deal lives in the data folder's `deals/` and the platform database, never in this repository, a log, a job result, an error message or a test.
- Nothing from a deal reaches a message, a draft, a brief, a call script or a model. No model-facing action (research, draft, approve, call prep, call notes, the call desk, the sweep, the triage, scoring, routes, the people directory, the contact book) loads `deals/`. `test/deals-handoff.test.mjs`: (1) walks every load list and every exported `*Loads` function in the source (found by reading the source, so a new one is included), and shows `deals/` is covered only by `deals`, `dealShow`, the three deal functions and `forget`; (2) shows that a widened copy of any model-facing list would fail; (3) scans every source file outside the deal modules for the folder name in quotes (`'deals'`, `"deals/"`, a template), a deal module (`deals-*.mjs`, `underwrite.mjs`, `comps.mjs`, `dealfields.mjs`) or a deal load function, and checks the scan and the walk against forms they must catch; (4) runs the briefer, drafter and call prep against a deal under exactly their load lists. It does not prove that no code assembles the folder name at run time; the unit of work is what stops that, because an action can read only what its load list names.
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

**A decimal typed into a percentage box is refused.** `0.15` in a percent box means 0.15 percent, which gives a plausible wrong answer, so the boxes below refuse under 1 percent with the sentence "... 0.15 percent is below 1 percent, which is almost always a decimal typed by mistake. Type 15 for 15 percent." Refused below 1 percent: the loan's own interest rate; the assumptions target annual return, cap rate, cross-check band, the income-versus-per-unit warning limit, the refinancing rate, the refinancing maximum loan-to-value, the discounted payoff's share of base value and the foreclosure sale's share of base value. Left alone, because under 1 percent is real there: the cap-rate spread, the cost percentages (discounted payoff cost, servicing, holding cost, selling cost), the modified interest rate (a forbearance can be near zero) and occupancy. A per-key, per-unit or per-square-foot value must be more than zero.

**Pressing Save inputs with nothing changed changes nothing.** A box counts as changed only when its text differs from what the form showed for the stored value, so a copied number keeps its source, date and row id however many decimals it holds. **A save from an out-of-date page is refused:** the form carries the deal's `updatedAt` and the save is refused, whole, with "Someone changed this deal while you were looking. Reload and try again." if the stored deal has moved on. The same goes for assumptions, which are part of the form.

**The state** comes from the metro for the six metros. A deal elsewhere is allowed with its state typed, but then the state's foreclosure months and legal cost must be given as assumptions for the deal, or the foreclosure exit says it cannot be worked out and why.

**Starting from a row** (by the row's id) copies the row's facts in as inputs, each with its row id:

| Row | Id | Copied | Never copied |
|---|---|---|---|
| County notice | `<source>:<number>` | the property's address, the stated unpaid balance, the metro by county, and from the county's parcel record the type, units and assessor's value | any party's name, the APN, the original principal |
| CMBS loan | `cmbs:<cik>:<asset>` | balance, rate, maturity, payment status, the property's name, city, size, year built, income, occupancy and valuation (with its date) | servicer, originator, trust, commentary |
| SBA 504 loan | `sba504:<hash>` | the first mortgage as approved (flagged: not today's balance), the type and metro | the street (it can be the owner's mailing address), the lender, the brand, any name |

## 2. The rule file

`underwriting.json`. **Every number is a placeholder marked `[CONFIRM]`.** A principal confirms a value by adding its path as it appears in the file (such as `capRates.hospitality.base`, `states.CO.legalCost`, `grid.capSteps` or `comps.minCount`) to `confirmed`; a path that is not a value in the file is refused when the file is read, in plain words. A run is **provisional** only when it uses a rule-file value that is still unconfirmed. Any value can be changed for one deal on the deal's page; that is the principal's own estimate, recorded with who and when, and is not provisional. A saved run records, for each assumption it used, the rule-file value and the override if any.

Sections: `capRates` and `perUnit` and `reserves` (by type), `crossCheck`, `disagreement`, `currentLoan`, `refinance`, `targetReturn`, `exits` (`dpo`, `modify`, `foreclose`), `states` (months and legal cost, by state), `grid`, `comps`.

**Which marked values make a run provisional.** Every value that changes a number in a run counts. The assumptions a run uses (all sections above except `grid` and `comps`) are listed in the run and can be overridden for a deal. The `grid` steps (`grid.capSteps`, `grid.monthSteps`) cannot be overridden but shape the sensitivity grid's numbers, so a run that shows the grid is provisional until both are confirmed; the run lists them as rule-file values. The `comps` values (`comps.capBand`, `comps.maxValuationAgeYears`, `comps.minCount`) change only the comparables panel, never a number in a run, so they do not make a run provisional; the panel shows "Placeholder filter, awaiting confirmation" until all three are confirmed.

## 3. The maths (`src/underwrite.mjs`)

- **Return convention.** An annual rate R, compounded once a year, unlevered. A flow in month m is worth `flow × (1+R)^(−m/12)` at the purchase. The highest bid is the sum of those present values.
- **Time and rates.** Whole months. No day counts: interest is rate/12 a month. Real loans often accrue actual/360 (about 1.4% more); that is not modelled.
- **Rounding.** Everything is computed unrounded; each dollar figure is rounded once, to the cent, half away from zero; ratios to six decimals.
- **Net cash flow (NCF)** = net operating income − size × the yearly reserve.
- **Value three ways, low / base / high.** Income: NCF ÷ (cap + spread), ÷ cap, ÷ (cap − spread). Per unit: size × low, base, high. Cross-check: the assessor's value or the CMBS valuation, whichever is newer and not older than the limit, ± a band. **Base value** is the income base when income is known, else the per-unit base; the cross-check never sets it. A warning shows when two methods differ by more than the limit. **When income cannot give a value** (income after reserves is zero or below, the cap rate is not above its spread, or the income or size is missing) the base value falls back to the per-unit value, and the page and the run say so: "Income after reserves is zero or below, so the value is the per-unit figure, not an income value."
- **Position.** Loan-to-value = unpaid balance ÷ base value (also at the low and high values). Debt service = twelve level payments `P·i/(1−(1+i)^−N)` (interest only: P × rate); coverage = NCF ÷ debt service. **Refinancing test:** the largest new loan = the lower of NCF ÷ (minimum coverage × the new loan's yearly constant) and the maximum loan-to-value × base value; the shortfall is the amount tested less that. **The amount tested is the total owed figure when the deal has one** (a refinance has to clear the whole claim), else the unpaid balance; the page and the run say which. Loan to value and debt service today are on the unpaid balance.
- **What is owed.** The deal may carry the bank's payoff figure (balance plus accrued and default interest, advances and fees). Where it does, a payoff or a sale cannot return more than that; where it does not, they are capped at the unpaid balance and the page says the cap ignores accrued and default interest. Bids are always shown as a share of the unpaid balance and of base value.
- **Exits.** Each lists its cash flows, month by month.
  - *Borrower pays off at a discount:* payoff = the lower of what is owed and (share × base value); a cost at the start, a cost on the payoff.
  - *Modify and hold:* interest collected monthly (no more than the property earns), servicing monthly, a cost at the start; at the end the loan is paid off for no more than a new lender would lend and no more than is owed.
  - *Foreclose, take title and sell:* the state's legal cost at the start; holding cost monthly; at the month the state's months plus the selling months, the sale (share × base value) less selling cost, capped at what is owed. Where the sale would exceed what is owed, the page says the result is capped at what is owed.
- **No bid.** A highest bid at or below zero means the cash flows are worth less than nothing at the target return: the page says "No bid meets the target. At the target return these cash flows are worth less than nothing." It shows no share of the balance. The deal's latest-run summary (`latest`: run number, date, save time, whether provisional, lowest and highest bid) holds only bids above zero, and the Deals list shows "No bid meets the target" when there are none.
- **Sensitivity grid.** The foreclose exit's highest bid, cap rate down the page against months to exit across it. Where the sale is capped a higher value only adds holding cost, so the bid is not always lower at a lower cap rate; those cells say they are capped.
- **Missing inputs** give "cannot be worked out: <what is missing>", for that part only. Nothing is guessed.
- **Not modelled:** borrowing, default interest as upside, a probability-weighted blend of exits, income during a foreclosure, growth.

## 4. Comparables (`src/comps.mjs`)

From the stored CMBS loans (`sources/edgar/loans.json`), per metro and property type: the count, and the median and quartiles of implied cap rate, value per key, unit or square foot, occupancy and coverage, with the range of valuation dates. Shown beside the assumptions. The filings' figures are the servicer's last report: valuations are often old, income may not be a full year, a portfolio loan can repeat one valuation. So each measure has its own filter (income above zero, a valuation that is the property's own and recent, a cap rate in a band, occupancy as a share, coverage between 0 and 10), the page says how many properties each filter left out, and a measure with fewer than the minimum shows its count only. Mixed-use properties are not compared.

## 5. Where it lives, and who can read it

The documents table's path rule (`supabase/migrations/20261113180000_platform_foundation.sql`) already accepts `deals/<id>.json` and `deals/<id>/run-0001.json`, so **no migration is needed**. Reading a document is allowed only to an active principal (row-level security, `documents_read`, `using (public.is_principal())`, with every other grant revoked); writing is only through `flush_uow`, which allows an active principal or the service role. No worker job runs on deals.

## 6. Deletion requests

A deal holds no person field, but its name and street are typed text. `forget` loads `deals/` (`LOADS.forget`) and blanks a deal's name or street when the shared matcher finds the person in it (their full name, address or phone, or street address; a surname alone is left, because a deal belongs to no institution). Saved runs hold no text from the deal, so there is nothing else to rewrite. The result counts the deals changed and names none.

## 7. The grade

**Grade under these assumptions. Not advice.** A grade says what a deal's inputs say under placeholder weights. It is never a recommendation to bid, buy or pass, and the pages say so.

**Three parts, side by side** (`src/dealgrade.mjs`, rules in `dealgrade.json`): **place** (the property and its market), **position** (the loan against the property) and **holder** (the bank that holds it). Each is **strong, fair or weak** with its points out of 100, its coverage and its list of components. Words only, never letters (a bank's priority is A or B; the grade never is). An **overall** figure is shown only beside the three parts, never alone. A part with too little data is "not enough data" and has no points; a part that cannot apply is "not applicable" with its reason. Any part (and the overall) with coverage below 100 percent always shows **"on N% of inputs"** beside its band, on the list and on the deal page.

**How a part is worked out.** A component earns `weight × clamp((value − worst) ÷ (best − worst), 0, 1)` (worst may be above best), or `weight × points[value]` for a lookup. A part's points are `100 × earned ÷ available`, over the components that have data. A component with no data is **missing**: never zero, never an average, out of the available weight. A component that does not apply to the deal's property type (each carries `appliesTo`; all of them apply to all three types today) is **not applicable**: out of the available weight and out of the coverage. Coverage = available ÷ total weight; a part under `minShare` (placeholder 50 percent) is "not enough data". Bands: strong from 70, fair from 45 (placeholders), read from the points as shown (one decimal), so a figure and its word agree. Each component lists the inputs it read (path, value, source, date, row id).

| Part | Components (weight) |
|---|---|
| Place | occupancy 25, occupancy of comparable properties 25, income value against per-unit value 20, age 10, in a target metro 5, size 15 |
| Position | loan to value 15, debt service coverage 15, debt yield 10, best highest bid as a share of what is owed 25, lien 10, inside the buy box size range 5, payment status 10, time to maturity 10 |
| Holder | bank distress points 45, bank timing points 30, bank priority 25 (the fit axis is shown, not scored: the deal is already a loan this holder holds) |

How many comparable properties exist is **not scored** (it says how far to trust a figure, not how good the property is). The count is shown among the inputs and decides only whether the comparables occupancy is missing (fewer than the minimum usable). Pending, not yet graded: submarket supply pipeline, population and job trend, rent or room-rate trend, flood and insurance exposure, crime and traffic counts, competitive set and brand (hotels), tenant mix and lease rollover (retail), property condition.

**The overall** is the weighted mean of the parts that have a grade (placeholder weights 30, 45, 25, renormalised over those parts), and needs place and position. It lists the parts it left out and why, and its own coverage.

**Confidence.** Each scored component has one basis, the weakest of what it rests on, and each part shows the share of its weight by basis: **sourced**, **estimate** (a principal's estimate or an override), **imprecise** (always 0 in this phase: it is there so the shape does not change when area figures that are not about this property arrive), and **rule** (a placeholder no principal has confirmed). Without per-section tracking in the calculator: a run-derived component (income against per-unit value, loan to value, coverage, bid room) is rule when the run is provisional, else estimate when the deal has any override or one of its own inputs is a principal's estimate, else sourced; comparables-based components are rule until the three `comps.*` values are confirmed; bank components are rule while `scoring.json` has no `_calibration` note or the bank row is provisional; a typed metro is an estimate, a metro copied from a row is sourced. The shares add up to 100. The grade is **provisional** while any `dealgrade.json` path it used (its components, `bands`, `minShare`, `overall`, `holder.axisFullShare`) is not in `confirmed`, or the run, the comparables, the scoring or the bank row is unconfirmed; the page lists exactly which.

**Who holds the loan.** `loan.holderKind` is a closed choice: a bank, a securitised trust or someone else, set from the form. A deal started from a CMBS row is stored as a trust; a deal with none stored derives it from where it began (a CMBS start is a trust). A trust and "someone else" make the holder part "not applicable" (a special servicer decides, and no servicer scoring exists yet). A bank needs the deal's FDIC certificate and that bank's stored score.

**The holder part reads the `candidates` table through the principal's own reader**, selecting only `key, tier, score, distress, fit, timing, provisional, period, filtered` (and `name` on the deal page only), filtered by the certificates in view. It never loads `candidates/` in a deals unit of work, scoring behaviour is unchanged, and if the read fails the part is "not enough data" and the page still renders. **The holder part is live.**

**Stored nowhere on the deal.** The grade is recomputed on every read, so it follows the inputs, the rule files and the bank score. Each **saved run freezes the place and position parts** (points, bands, components, whether provisional, and a hash of `dealgrade.json`) so a bid decision can be read against what was known; the holder part is not frozen and the run page says it is live. A frozen grade holds numbers, sources, dates and row ids in the grade's own words, and no name, street or city.

**The bank link.** The deal's FDIC certificate is typed by a principal. Stored county documents and SBA 504 loans carry no matched certificate on the row itself (the county index in `loans/events.json` and `loans/banks/` does keep a derived match by document id, and the SBA lender is matched by name when a search is read), so "start from a row" does not copy one. No bank picker is built yet.

**Known limits.** The confidence basis uses the whole run's state, not per-section tracking (over-cautious, honest); per-section tracking is a follow-up. A board that lists deals by grade will read every run file under `deals/`, which is accepted for now.
