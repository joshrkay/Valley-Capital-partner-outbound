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

The Census takes its key as a URL parameter (`CENSUS_API_KEY`). Every request to api.census.gov carries it, **including the two metadata probes of the next vintage**. It is never logged, stored, put in an error, a job result, a run-log line or a stored source URL: `scrubKey` wraps every caught message, the run log holds the table, level and vintage only, stored `source` URLs have no query string, a missing key fails before any request (`missing_census_key`) and a key that is not 16 to 64 letters and digits fails the same way (`bad_census_key`), neither echoing it. A planted key is searched for in every output in the tests.

## 3. Facts

### Checked (key-free metadata, read by the planning pass on 2026-12-10; this build made no request of any kind to api.census.gov)

- `.../data/2024/acs/acs5/geography.json`: `zip code tabulation area` (860) needs no `in`, so one nationwide request; `county` (050) needs `state`, wildcard on state; `tract` (140) needs state and county.
- `.../data/2024/acs/acs5/variables.json` and `groups/B25004.json`: each variable named above exists, with `E`, `EA`, `M` and `MA` forms.
- `.../data/2024/acs/acs5.json`: dataset `ACSDT5Y2024`, licence CC0.
- `.../data/2023/cbp/geography.json`: `county` and `zip code` (861, no `requires`). `variables.json`: `EMP`, `ESTAB`, `PAYANN` have flag attributes `EMP_F`, `ESTAB_F`, `PAYANN_F`; `EMP_N` is the noise range and has its own flag. `NAICS2017` includes `00`, `721`, `722`, `44-45`, `71`. `examples.json`: the Bureau's own predicates `NAICS2017=00`, `LFO=001`, `EMPSZES=001`.
- Newest vintages: `.../2025/acs/acs5/geography.json` and `.../2024/cbp/geography.json` answered 404, so ACS 2024 and CBP 2023 are current.

### Seen

- The jam codes (page "Notes on ACS estimate and annotation values", 1-year path, linked from the 5-year): -666666666 estimate could not be computed (too few sample observations); -999999999 estimate or margin cannot be shown (insufficient sample cases); -888888888 not applicable; -222222222 margin could not be computed; -333333333 margin could not be computed for an open-ended median; -555555555 margin not appropriate because the estimate is controlled (no sampling error, treated as zero); "Varies" with `median-` or `median+`: the median is in the lowest or highest open-ended interval; null: no data. Applies to the 5-year detailed tables at ZIP level: **Seen, not Checked**. The code stores each as missing with its reason, never as a number and never as 0.
- A key is needed on every data query, at most 50 variables a call, no stated numeric rate limit, and the notice above.

### Unconfirmed (the adapter refuses shapes it does not expect; a manually started spike prints the shapes, section 7)

- ZCTA wildcard behaviour, response size and time (the one nationwide ZIP request could time out; the fallback, state-level ZCTA collections by `ucgid`, is untested), and whether every table exists at ZCTA level.
- That the ZCTAs are the 2020 geography.
- `NAICS2017=44-45` as a predicate; `LFO=001` and `EMPSZES=001` at ZIP level; the meaning of every CBP flag (`D`, `S`, `N`, the size-class letters) and noise letters `G`, `H`, `J` (the grade reads noise shares 0.02, 0.05 and 0.10, **placeholders**); whether a missing industry row means zero establishments (the page says "not listed" and never reads it as zero).
- **The margin-of-error formulas** and the 90 percent confidence level of ACS margins. The Census handbook (www.census.gov) could not be read in this build (the host was not reachable from the session; it has to be allowed in the session's network settings to read it). The formulas are from memory: a sum's margin is the root of the summed squares; for a proportion P = X/Y of a subset, sqrt(mX^2 - P^2 mY^2)/Y, with a plus under the root when the radicand is negative; for a ratio R = X/Y, sqrt(mX^2 + R^2 mY^2)/Y. The tests pin them to hand arithmetic (rental vacancy 310/6,570 = 0.047184, margin 0.019542; income ratio 72,000/85,000 = 0.847059, margin 0.106556), which proves the code does what is written here, not that the formulas are the Census's. **Read the handbook chapter on calculating margins of error and move this to Checked.**
- A ZCTA approximates a ZIP, many ZIPs have none, a ZCTA can straddle counties, and nothing checks a ZIP against its state. The panel prints the ZIP it used, and a ZIP is never matched to a nearby one.
- ZIP-level County Business Patterns are mostly suppressed for jobs and payroll; that is why the grade uses the county's.

## 4. Derived figures and the margin rule

- **Rental vacancy** (ZIP): for rent / (for rent + rented not occupied + renter occupied) = B25004_002 / (B25004_002 + B25004_003 + B25003_003). Missing if any of the six cells is missing, if a margin is unknown, or if the three sum to under 100 rental homes.
- **Income ratio** (ZIP over county): ZIP median household income / county median. Missing if either is missing or open-ended.
- **Jobs per resident** (county): CBP employees for all sectors / ACS population. Missing unless the employment flag is empty and a noise letter is given. Its relative margin is the root of the noise share squared plus the population's relative margin squared. The CBP vintage (2023) and the ACS period (2020-2024) differ, and the panel says so.
- **Margin rule** (relative margin = margin / value): up to 0.30 normal; above 0.30 and below 1.00 the figure counts with its value, is marked **wide** and shown with its margin, and is **imprecise** in the grade's confidence; from 1.00 it is **not used** ("the margin of error is as large as the figure"). A zero figure is zero only with a zero margin. The two numbers are placeholders [CONFIRM] in `area.json` (and in `dealgrade.json`, which keeps its own copy so the grade code stays pure).

## 5. Where it lives

`area/state.json` (counts only: vintages, periods, pulled-on dates, request and row counts, whether complete), `area/acs/zcta/<zip3>.json`, `area/acs/county/<state2>.json`, `area/cbp/zip/<zip3>.json`, `area/cbp/county/<state2>.json`. A cell is `[estimate, margin]`, `[estimate, null, "moe"]`, `[null, null, why]` (`sample`, `cases`, `na`, `null`, `unreadable`) or `[estimate, margin, "open"]`. The deal page reads exactly the paths for the ZIP and county it shows, in a read-only load that is never in a unit of work with `deals/`. No model-facing action loads `area/` (a test proves it); the figures are public but a prompt carrying "figures for this property's ZIP" would locate a deal.

## 6. A pull, and what refuses one

All requests of a table are held in memory; nothing is stored until all of them succeeded and passed validation. ACS and CBP are independent. A table is refused, nothing stored and `state.json` not advanced, when: a requested column is missing; a row is not as wide as the header; a geography appears twice; the body is not JSON; the body was cut by `maxBytes`; rows fell more than `maxRowDropPercent` against the stored count; a metro county is missing from its state's response; more than `maxSuppressedPercent` of rows are wholly suppressed. Writes go shards first, `state.json` last; a shard carries its own vintage and pulled-on date, and the page says "being refreshed" when it differs from `state.json`. A new vintage is reported, never adopted (`autoAdvance: false`).

## 7. Owner steps

1. A free Census key (the sign-up page is on census.gov; this URL was not re-checked).
2. For a first run, `export CENSUS_API_KEY=...` in the owner's shell only, never in a file; for the scheduled run, the repository secret `CENSUS_API_KEY` (the "Run queued jobs" step only).
3. Start the manual spike step (prints header names, row counts, flag letters and jam counts only; writes nothing). Move the Unconfirmed items above to Checked, or tell the builder what differs.
4. `outbound sources run area`, then push the documents to the platform (no migration: the documents table takes these paths).
5. Later and separately: apply `supabase/migrations/20261212120000_jobs_area.sql` by hand, set `AREA_ENABLED=true`. Nothing above depends on it.

## 8. What it cannot tell

Nothing about the building. A survey estimate for a whole ZIP area can have a wide margin, and a small ZIP often does: the page shows the margin, marks it wide, and the grade counts a wide figure as imprecise. No figure here recommends anything.
