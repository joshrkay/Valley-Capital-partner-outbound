# The area around a property (U3a)

Facts about the neighbourhood of a deal, from free Census Bureau tables that are **pulled once for everyone**, never for one deal: rental vacancy in the ZIP area, household income against the county, jobs per resident in the county, each with its margin of error. They show on the deal page, and three of them feed the place part of the grade (docs/underwriting.md section 7).

The marks are those of docs/data-sources.md. **Checked**: a request or page was read and said so. **Seen**: read on a page, but of a neighbouring product or a summary. **Unconfirmed**: remembered or inferred; the adapter refuses any shape it does not expect, and no figure rests on it until it moves.

> This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.

That notice shows word for word on the area panel and here. The caveat that goes with every figure: these are survey estimates for the whole ZIP area or county, not this building's rent, income or occupancy. A ZIP code tabulation area is the Census Bureau's approximation of a postal ZIP and can differ from it.

## 1. What is pulled, and what is never sent

- **ACS 5-year detailed tables, vintage 2024 (period 2020-2024)**, ZIP code tabulation areas (ZCTA) and the six metros' counties: population (B01003), housing units (B25001), total, occupied and vacant homes (B25002), tenure (B25003), vacant homes by status (B25004: for rent, rented not occupied), median gross rent (B25064), median household income (B19013). Each with its margin of error.
- **County Business Patterns, vintage 2023**, ZIPs and counties, for all sectors (`00`), accommodation (`721`), food service (`722`), retail trade (`44-45`) and arts and recreation (`71`): establishments, employees, annual payroll, the noise range and the flags.
- The request list is **a function of `area.json` and `metros.json` alone** (`requestList` in `src/area.mjs` takes no deal; the source module imports no deal module). 36 data requests: one nationwide ZIP-area request, one county request for each of the five states of the metros (04, 06, 08, 32, 48), and one CBP request per sector for ZIPs and for each state's counties. Nothing in a URL is a ZIP, a county, an address or a name from a deal. A test proves it.
- **Stored only for the buy-box states and the six metros.** ZIP areas are kept only for ZIPs whose three-digit prefix falls in the ranges in `area.json` (AZ 850-865, CA 900-961, CO 800-816, NV 889-898, TX 750-799 and 885): about 3 MB of documents instead of about 18. County figures are kept only for the 21 counties of the six metros. A deal ZIP outside the ranges reads "ZIP areas are stored only for AZ, CA, CO, NV and TX", never a guess. **Unconfirmed**: the prefix ranges (from memory of the postal allocation; no source was readable).
- Tracts are **off** (`acs5.tracts.enabled: false`). There is no geocoder, so no address ever leaves.
- `area.json` is not loaded by `loadRules`; no model-facing step parses it.

## 2. The key

The Census takes its key as a URL parameter (`CENSUS_API_KEY`). Every request to api.census.gov carries it, **including the two metadata probes of the next vintage**. A missing key fails before any request (`missing_census_key`), and so does one that is not 16 to 64 letters and digits (`bad_census_key`), whether it comes from the environment or is handed to a function as an argument; neither is echoed. The key is **never logged, stored, put in an error, a job result, a run-log line or a stored source URL**, and this holds by rule rather than by luck: **nothing textual from a response body is stored, returned, printed, logged or put in a sentence unless it matches a strict pattern for what it is.** A flag is one or two capital letters (anything else in a flag cell is stored as the word `unreadable`, never as its text; a lowercase letter reads as unreadable too, which is still a missing figure); a geography code is digits of the exact length; a number is a parsed number; a noise letter is one capital; the spike shows a header name only when the request asked for it (it is in the request's column list, its geography columns or its predicate names; every other name is only counted, however it looks), a flag value only when it is one or two capitals, and an annotation value only when it is one of `median-`, `median+`, `*****`, `***`, `**`, `(X)`, `-`, `N`; place names come from `metros.json` and never from a response. An error is reduced to one sentence ("HTTP 400 from https://api.census.gov/data/2024/acs/acs5", "The request failed (a network error)", "A redirect was refused"): no response body, no error message and no host a redirect named is repeated. On top of that every result and the spike's whole output pass through `scrubKey`, which is idempotent, and the key is sent as a request parameter so an HTTP error that names the base URL never holds it. The tests plant a key in a flag cell, a noise cell, a header name (alone and as `key=<key>`), a NAME column, a data cell, an annotation, a geography cell and an error body, and look for it in every stored document, the state, every result, every run-log line and all printed output, for a normal run and for the spike.

## 3. Facts

### Checked (key-free metadata, read by the planning pass on 2026-12-10; this build made no request of any kind to api.census.gov)

- `.../data/2024/acs/acs5/geography.json`: `zip code tabulation area` (860) needs no `in`, so one nationwide request; `county` (050) needs `state`, wildcard on state; `tract` (140) needs state and county.
- `.../data/2024/acs/acs5/variables.json` and `groups/B25004.json`: each variable named above exists, with `E`, `EA`, `M` and `MA` forms.
- `.../data/2024/acs/acs5.json`: dataset `ACSDT5Y2024`, licence CC0.
- `.../data/2023/cbp/geography.json`: `county` and `zip code` (861, no `requires`). `variables.json`: `EMP`, `ESTAB`, `PAYANN` have flag attributes `EMP_F`, `ESTAB_F`, `PAYANN_F`; `EMP_N` is the noise range and has its own flag. `NAICS2017` includes `00`, `721`, `722`, `44-45`, `71`. `examples.json`: the Bureau's own predicates `NAICS2017=00`, `LFO=001`, `EMPSZES=001`.
- Newest vintages: `.../2025/acs/acs5/geography.json` and `.../2024/cbp/geography.json` answered 404, so ACS 2024 and CBP 2023 are current.

### Checked (documents read in the fix round, plain Census PDFs fetched with curl; still no request to api.census.gov)

- **"Understanding and Using American Community Survey Data: What All Data Users Need to Know", chapter 8, "Calculating Measures of Error for Derived Estimates" (U.S. Census Bureau, 2020 edition; its worked examples use 2015 data), printed pages 59 to 67:**
  - Sum: the margin of the sum is the square root of the sum of the squared component margins (formula 1, pp. 59-60).
  - Proportion, the numerator a subset of the denominator: MOE(P) = (1/Y) sqrt(MOE(X)^2 - P^2 MOE(Y)^2), and "if the value under the square root is negative, substitute a plus for the minus sign", which is the ratio formula (formula 6, p. 64).
  - Ratio: MOE(R) = (1/Y) sqrt(MOE(X)^2 + R^2 MOE(Y)^2) (formula 7, p. 65).
  - A 90 percent confidence interval is the estimate plus and minus the margin of error, and SE = MOE / 1.645 (formula 2; p. 66).
- **"American Community Survey: Worked Examples for Approximating Standard Errors Using American Community Survey Data" (2025), pdf pages 2-3:** "The ACS uses a 90 percent confidence level for the margin of error", Z = 1.645 for data published 2006 to the present; the same sum, proportion and ratio approximations; a zero estimate is an exception whose standard error comes from "a special procedure".
- **"American Community Survey: Accuracy of the Data (2025)", pdf pages 22-24:** a margin shown as `*****` (the estimate is controlled) has no sampling error and "a standard error of zero should be used"; the exceptions list (zero estimates use a special procedure; `**` no or too few sample observations; `***` an open-ended median).
- **"Instructions for Applying Statistical Testing to ACS Data" (2025), page 4:** for the special case where the proportion P equals 1, SE(P) = SE(A) / B (so the margin is the numerator's margin over the denominator).

### Seen

- The jam codes (page "Notes on ACS estimate and annotation values", 1-year path, linked from the 5-year): -666666666 estimate could not be computed (too few sample observations); -999999999 estimate or margin cannot be shown (insufficient sample cases); -888888888 not applicable; -222222222 margin could not be computed; -333333333 margin could not be computed for an open-ended median; -555555555 margin not appropriate because the estimate is controlled (no sampling error, treated as zero); "Varies" with `median-` or `median+`: the median is in the lowest or highest open-ended interval; null: no data. Applies to the 5-year detailed tables at ZIP level: **Seen, not Checked**. The code stores each as missing with its reason, never as a number and never as 0.
- A key is needed on every data query, at most 50 variables a call, no stated numeric rate limit, and the notice above.

### Unconfirmed (the adapter refuses shapes it does not expect; a manually started spike prints the shapes, section 7)

- ZCTA wildcard behaviour, response size and time (the one nationwide ZIP request could time out; the fallback, state-level ZCTA collections by `ucgid`, is untested), and whether every table exists at ZCTA level.
- That the ZCTAs are the 2020 geography.
- `NAICS2017=44-45` as a predicate; `LFO=001` and `EMPSZES=001` at ZIP level; the meaning of every CBP flag (`D`, `S`, `N`, the size-class letters) and noise letters `G`, `H`, `J` (the grade reads noise shares 0.02, 0.05 and 0.10, **placeholders**); whether a missing industry row means zero establishments (the page says "not listed" and never reads it as zero).
- **The zero-estimate rule in a sum:** when more than one of the summed estimates is zero, only the largest of their margins is included, once (used for the rental vacancy denominator). It was **seen in a search result only, not read**: it is not in the 2025 Worked Examples or the Accuracy document I read, which say only that a zero estimate has a special procedure. It is implemented as stated and stays Unconfirmed.
- The tests pin the formulas to hand arithmetic (rental vacancy 310/6,570 = 0.047184, margin 0.019542; income ratio 72,000/85,000 = 0.847059, margin 0.106556); the formulas themselves are now Checked above.
- That the real CBP size-class flags are lowercase letters (`a` to `m`) is not known; the code reads a flag only if it is one or two capitals, so a lowercase flag reads as `unreadable`, which is a missing figure either way.
- A ZCTA approximates a ZIP, many ZIPs have none, a ZCTA can straddle counties, and the ZIP-to-state table above is itself Unconfirmed. A ZIP whose state (from that table) differs from its county's state stops the income comparison for that deal (the ZIP's income is not divided by that county's, and the panel shows one warning line); and a county that is not in the deal's own state is refused when it is typed. The panel prints the ZIP it used, and a ZIP is never matched to a nearby one.
- ZIP-level County Business Patterns are mostly suppressed for jobs and payroll; that is why the grade uses the county's.

## 4. Derived figures and the margin rule

- **Rental vacancy** (ZIP): for rent / (for rent + rented not occupied + renter occupied) = B25004_002 / (B25004_002 + B25004_003 + B25003_003). Missing if any of the six cells is missing, if a margin is unknown, or if the three sum to under 100 rental homes.
- **Income ratio** (ZIP over county): ZIP median household income / county median. Missing if either is missing or open-ended.
- **Jobs per resident** (county): CBP employees for all sectors / ACS population. Missing unless the employment flag is empty and a noise letter is given. Its relative margin is the root of the noise share squared plus the population's relative margin squared. The CBP vintage (2023) and the ACS period (2020-2024) differ, and the panel says so.
- **Margin rule for a figure on the page** (relative margin = margin / value): up to 0.30 normal; above 0.30 and below 1.00 the figure is marked **wide** with its margin; from 1.00 it is not used ("the margin of error is as large as the figure"). A zero figure with a margin shows as "0 ± m" with no verdict word.
- **Margin rule for the three figures the grade reads** (placeholders [CONFIRM], in `dealgrade.json` as `areaMargins`, which keeps its own copy so the grade code stays pure): the margin is judged by the **smaller of two shares**, the margin over the figure itself and the margin over the width of the component's own scale |best - worst| (0.06 for rental tightness, 0.6 for income, 0.3 for jobs), against the same two thresholds (wide above 0.30, not used from 1.00). So the tightest market, with a figure of 0 and a margin, can still score; a zero figure with a zero margin is usable; a wide one still counts and is the **imprecise** share of confidence. The reason a figure is not used states both shares. The panel shows these three figures with the component's verdict.
- **Formulas used** (Checked above): the sum's margin; the proportion's margin, with the plus under the root when it would be negative and, for P = 1, the numerator's margin over the denominator; the ratio's margin; and in a sum with more than one zero estimate only the largest zero margin once (Unconfirmed).

## 5. Where it lives

`area/state.json` (counts only: vintages, periods, pulled-on dates, the number of requests made and the row counts, whether complete), `area/acs/zcta/<zip3>.json`, `area/acs/county/<state2>.json`, `area/cbp/zip/<zip3>.json`, `area/cbp/county/<state2>.json`. A cell is `[estimate, margin]`, `[estimate, null, "moe"]`, `[null, null, why]` (`sample`, `cases`, `na`, `null`, `unreadable`) or `[estimate, margin, "open"]`. The deal page reads exactly the paths for the ZIP and county it shows, in a read-only load that is never in a unit of work with `deals/`. No model-facing action loads `area/` (a test proves it); the figures are public but a prompt carrying "figures for this property's ZIP" would locate a deal.

## 6. A pull, and what refuses one

All requests of a table are held in memory; nothing is stored until all of them succeeded and passed validation. ACS and CBP are independent. A table is refused, nothing stored and `state.json` not advanced, when: a requested column is missing; a row is not as wide as the header; a geography appears twice; the body is not JSON; the body was cut by `maxBytes`; rows fell more than `maxRowDropPercent` against the stored count; a metro county is missing from its state's response; more than `maxSuppressedPercent` of rows are wholly suppressed. Writes go shards first, `state.json` last; a shard carries its own vintage and pulled-on date, and the page says "being refreshed" when it differs from `state.json`. A new vintage is reported, never adopted (`autoAdvance: false`).

## 7. Owner steps

1. A free Census key (the sign-up page is on census.gov; this URL was not re-checked).
2. For a first run, `export CENSUS_API_KEY=...` in the owner's shell only, never in a file; for the scheduled run, the repository secret `CENSUS_API_KEY` (given to the "Run queued jobs" step and the manual spike step only, in `.github/workflows/platform-worker.yml`).
3. Start the platform worker workflow by hand with the `area_spike` input (it runs `outbound sources run area --spike`: it prints only the header names the request asked for (its columns, its geography columns such as "zip code tabulation area" and "zip code", and its predicate names; every other name is only counted, as "other column names"), row counts, single flag letters, the annotation values `median-`, `median+`, `*****`, `***`, `**`, `(X)`, `-` and `N` where a column holds them, and jam counts only; every other name or value is only counted, into the Actions log of a public repository, and writes nothing). Move the Unconfirmed items above to Checked, or tell the builder what differs.
4. `outbound sources run area`, then push the documents to the platform (no migration: the documents table takes these paths).
5. Later and separately: apply `supabase/migrations/20261212120000_jobs_area.sql` by hand, set `AREA_ENABLED=true`. The monthly queue step (the 8th, 18:17 UTC) then runs the job `sources.area`; a quiet month is two small probes of the next vintage and no pull. Steps 1 to 4 do not depend on it.

## 8. Limits of the checks

The hand-off checks (docs/underwriting.md section 8) are scans of source text. For the area modules: no file outside `src/area.mjs`, `src/sources/area.mjs`, `src/uow.mjs`, `cli.mjs`, `src/platform/worker.mjs` and the deals pages names the area tables, lists or modules, in any quote form (a template literal, a query string on the specifier, `engine()` or `createRequire` with the literal name). In the **deal-side files** (`src/area.mjs` and the other deal modules, `web/lib/deals-*.mjs`, and `web/app/deals/**`; the loop is not widened to every web file) a loader that is not a plain string (`createRequire`, `engine()` or `import()` with a computed argument), any use of the `engine` identifier other than an immediate call with a string literal starting `'src/'`, `Reflect.apply`, a `globalThis[...]` lookup and `import.meta.resolve` fail the test. **Known limits:** a module name or path assembled from pieces at run time, or a computed property name, cannot be seen by reading source. The unit of work does **not** stop an import: it limits which data documents an action can load (an action reads only what its load list names), so it is what protects the stored data if such an import slipped through, not what prevents the import.

## 9. What it cannot tell

Nothing about the building. A survey estimate for a whole ZIP area can have a wide margin, and a small ZIP often does: the page shows the margin, marks it wide, and the grade counts a wide figure as imprecise. No figure here recommends anything.

## 10. Worked examples (invented figures; the first run reproduces them without special cases)

Today is 2026-12-10. The populations and incomes below are round test figures, not Census figures. Position and holder are unchanged, so only place changes.

**Hotel, 100 keys built 1998 in Austin (county 48453), occupancy 0.68 (broker), comparables median 0.74, the metro typed by a principal.**
- **Area not loaded:** place 38.022 of 70 = 54.317, shown 54.3 fair on full coverage; position 90.5, holder 68.9, overall 74.226 shown 74.2 strong; confidence 50 / 5 / 0 / 45 (sourced / estimate / imprecise / rule) for place.
- **Area loaded** (county jobs 600,000 over population 1,330,000 = 0.451128; rental tightness and income do not apply to a hotel): occupancy 4.375, market occupancy 3.5, income support 14, age 4.48, metro 3.5, size 8.167, job base 6.704 (fraction 0.670426). 44.726 of 80 = 55.907, shown 55.9 fair on full coverage. Overall 0.30 x 55.907 + 0.45 x 90.458 + 0.25 x 68.9 = 74.703, shown 74.7 strong. Place confidence 56.25 / 4.375 / 0 / 39.375.

**Apartments, 120 units built 2004 in Denver (county 08031, ZIP 80202), started from a CMBS row, occupancy 0.91, only 4 comparables.**
- **Area not loaded:** place 90.758 on 75 percent of inputs (47.648 of 52.5), shown 90.8 strong; overall 87.468 on 90 percent, shown 87.5 strong.
- **Area loaded:** rental vacancy 310 / 6,570 = 0.047184 with margin 0.019542 (relative 0.4142, margin over the scale 0.3257: wide, so imprecise), 10.563 points; income ratio 72,000 / 85,000 = 0.847059 with margin 0.106556 (normal), 3.294 points; jobs per resident 360,000 / 715,000 = 0.503497 (normal), 8.450 points. Market occupancy is missing. Place 69.955 of 82.5 = 84.794, shown 84.8 strong on 82.5 percent of inputs (the page rounds to 83); overall (holder not applicable) 85.082, shown 85.1 strong on 93 percent. Place confidence 68.48 / 0 / 14.55 / 16.97.
