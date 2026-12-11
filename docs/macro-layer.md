# The macro layer: rates, bank stress, CMBS credit conditions, the maturity wall

Written 2026-12-10. Code: `src/macro.mjs` (the brief and the composed view), `src/macro-rules.mjs` (rules, store, hand import),
`src/sources/macro.mjs` (the public-endpoint sync). Rules: `macro-series.json`. Tests: `test/macro.test.mjs`.

This is the top of one market view: **macro → metro → submarket**. The bottom is the submarket brief
(`src/market-intel.mjs`); the metro's own bank and CMBS figures come from the quarterly market data pack (`src/market.mjs`), which
this layer reads and never recomputes.

## 1. What it does

- Keeps the national indicators a distressed-CRE-debt buyer cites, each with a source, cadence, staleness limit, plausibility
  bounds, wording and a flag for whether it may go in a message. All of that is in `macro-series.json`, not in code.
- Stores observations in the private data folder at `market-evidence/macro.json`. Two ways in, one store, one set of checks:
  - **Hand import** (`importMacroObservations`): a named principal reads the figure at its source and imports series id, date,
    value and the https link. JSON records or a CSV sheet (`parseMacroCsv`).
  - **Sync** (`syncMacro`): fetches only the series whose public endpoints were confirmed (section 3).
- Builds a brief (`buildMacroBrief`): latest value, change over 3 and 12 months, age, talking points, a sector lens, and gaps.
- Composes one view (`composeMarketView`) with the submarket brief and, optionally, the market data pack.

## 2. Rules the code holds

1. **Every number is computed in code.** No model is called anywhere in this layer.
2. **A figure in a talking point is a stored observation**, shown to the series' `decimals` places (ordinary rounding, half away
   from zero), with its publisher and date. A change is the later stored value minus the earlier one, subtracted in decimal and
   rounded afterwards, said in points for a rate. Each point lists the observations it used (`observations`) and the figure strings
   it printed (`figures`).
3. **Stale or missing is a gap, never a silent input.** A series older than its `staleDays`, or with nothing stored, is listed in
   `gaps` with how to fill it, and appears in no talking point and no lens rule. An observation dated after `asOfDate` is ignored.
4. **A change with no history is null.** The 3- and 12-month change needs a stored observation within the cadence's tolerance of
   the anchor date (`changeWindows.toleranceDays`). Otherwise it is null with the reason, and the sentence leaves the clause out.
5. **Proprietary numbers are hand-import only.** Trepp, CRED iQ, Moody's and MBA figures need a publisher from the source's list
   and a link. `validateMacroSeries` refuses a rules file that gives a proprietary series a fetch adapter or marks it
   `outreach_safe`; `syncMacro` refuses the series by name; `normalizeObservation` refuses it on the fetch path.
6. **Plausibility bounds, not clipping.** A value outside a series' `bounds` is refused with the range. On the sync path it fails
   that series only and nothing of the series is stored.
7. **Polite fetching**, as the other adapters: a named User-Agent (the run refuses while it is a `[CONFIRM]` placeholder),
   `robots.txt` read once per host and obeyed, requests spaced by `minIntervalMs` or a longer Crawl-delay, redirects only to the
   source's own host, a size cap, one run-log line per source in `sources/runs.jsonl`.
8. **Keys come from the environment and are never stored.** The FRED key rides on the request URL and is stripped from every error;
   a stored `sourceUrl` is the public page to cite, never the request.
9. **`use` is only a flag.** `outreach_safe` means the figure is public and may be offered to the drafter; a figure still reaches a
   message only through the claims, lint and approval chain. A lens sentence is downgraded to `internal_only` when any series it
   uses is `internal_only`.

## 3. Sources: what was verified on 2026-12-10, and what was not

All checks were anonymous, with a generic client name, one or two requests per host. No key, login or firm detail was used.

### Verified by a live request (these have adapters)

| Series | Source and exact address | Format | Key | Terms and robots |
|---|---|---|---|---|
| `ust_2y`, `ust_5y`, `ust_10y`, `curve_10y_2y` (computed: 10-year minus 2-year, same day) | U.S. Treasury daily par yield curve. `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=YYYY` (one year; `field_tdr_date_value_month=YYYYMM` for a month). Documented at [home.treasury.gov/treasury-daily-interest-rate-xml-feed](https://home.treasury.gov/treasury-daily-interest-rate-xml-feed). | Atom XML; one `<entry>` per business day with `<d:NEW_DATE>` and `<d:BC_2YEAR>`, `<d:BC_5YEAR>`, `<d:BC_10YEAR>`. The 2025 year answered 249 entries in about 345 KB. | None | The feed page states no terms; a U.S. government work. `robots.txt`: `User-agent: *`, `Allow: /`, no Crawl-delay. |
| `sofr` | Federal Reserve Bank of New York reference rates. `https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (also `/last/N.json`). | JSON: `{ "refRates": [{ "effectiveDate", "type": "SOFR", "percentRate", ... }] }` | None | `robots.txt` answered 404. **Terms not read** (see below), so the series ships `internal_only`. |
| `bank_cre_noncurrent_rate`, `bank_multifamily_noncurrent_rate`, `bank_nonfarm_nonres_noncurrent_rate`, `bank_cre_concentration` | FDIC BankFind. `https://api.fdic.gov/banks/financials?filters=REPDTE:[YYYYMMDD TO YYYYMMDD]&fields=REPDTE&agg_by=REPDTE&agg_sum_fields=...&agg_limit=N&limit=1&format=json`. API docs: [banks.data.fdic.gov/docs](https://banks.data.fdic.gov/docs/). | JSON: `{ "data": [{ "data": { "REPDTE": "20260930", "count": 4284, "sum_LNREMULT": ..., ... } }] }`, one row per quarter, sums in thousands of dollars over every insured bank. | None | Public data; the same API `src/sources/fdic.mjs` reads. `robots.txt` answered 404. |
| `bank_cre_delinquency_rate` | Federal Reserve, Charge-Off and Delinquency Rates on Loans and Leases at Commercial Banks, all banks, seasonally adjusted. [federalreserve.gov/releases/chargeoff/delallsa.htm](https://www.federalreserve.gov/releases/chargeoff/delallsa.htm) (last update shown: December 1, 2026). | HTML table: `<th id="date1">2026:3</th>` and cells whose `headers` attribute names the column; the commercial real estate column is `RECI`. | None | A Board release. `robots.txt` answered 404. |

Notes on the FDIC figures:
- The rates are computed here from the sums: noncurrent (90 days or more past due, plus nonaccrual) over balance, for construction,
  multifamily and nonfarm nonresidential. The field names are those of `src/metrics.mjs` `CATEGORIES`.
- Call Reports do not separate hotel or retail from other commercial property; the wording says so.
- The newest quarter can hold only the banks that have filed. A quarter with fewer than `http.minCountShare` (0.9) of the prior
  quarter's bank count is left out.
- The API drops an unknown field name silently, so the parser fails when an asked-for sum is absent.
- `bank_cre_concentration` is an industry aggregate **of our own definition** (the loan lines of `CONCENTRATION.cre` over tier 1
  capital plus the allowance). It is not the bank-by-bank supervisory screen. `internal_only`, `[CONFIRM]`.
- The Fed's delinquency rate (30 days or more past due, plus nonaccrual, commercial banks only) and the FDIC noncurrent rate
  (90 days or more, plus nonaccrual, all insured banks) are different measures and are worded differently.

### Verified to exist, but gated (an adapter exists and is switched off)

| Series | Source | Why it is off |
|---|---|---|
| `sloos_cre_tightening_nonfarm_nonres` (`SUBLPDRCSN`), `sloos_cre_tightening_multifamily` (`SUBLPDRCSM`), `sloos_cre_tightening_construction` (`SUBLPDRCSC`) | FRED, `https://api.stlouisfed.org/fred/series/observations?series_id=...&api_key=...&file_type=json`. Format documented at [fred.stlouisfed.org/docs/api/fred/series_observations.html](https://fred.stlouisfed.org/docs/api/fred/series_observations.html): `{ "observations": [{ "date", "value": "8.8" }] }`. | A request without a key answered HTTP 400. The key must be registered, and `docs/data-sources.md` D4 (counsel's view of FRED's terms for a commercial user) is open. `sources.fred.enabled` ships `false`; while false the adapter makes no request. With it on, the key is read from `FRED_API_KEY`. |

What was read about FRED: the series page for `SUBLPDRCSN` exists (title "Net Percentage of Domestic Banks Tightening Standards for
Commercial Real Estate Loans Secured by Nonfarm Nonresidential Structures", quarterly, source the Board, tagged "Public Domain:
Citation Requested"). The [API terms](https://fred.stlouisfed.org/docs/api/terms_of_use.html) require the notice "This product uses
the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis." and say third-party series need the
owner's permission beyond personal use. `SUBLPDRCSM` and `SUBLPDRCSC` were not opened today; `docs/data-sources.md` 2.5 records
them as seen earlier.

### Hand import only (no adapter)

| Series | Read it at | Why no adapter |
|---|---|---|
| The three SLOOS series, while FRED is off | [federalreserve.gov/data/sloos.htm](https://www.federalreserve.gov/data/sloos.htm) (current release: October 2026) | Each survey has its own page. The data package is a zipped XML (`/releases/sloos/data/FRB_SLOOS_xml.zip`), and the page says the Data Download Program is being retired (data packages March 31, 2027; the tool July 1, 2027). No stable no-key address was confirmed. |
| `problem_bank_count` | [fdic.gov/quarterly-banking-profile](https://www.fdic.gov/quarterly-banking-profile) (latest: third quarter 2026) | The count is in the quarterly release text. No machine-readable address for it was found. |
| `cmbs_delinquency_*`, `cmbs_special_servicing_*` (overall, lodging, multifamily, retail) | The vendor's own public release or a licensed report: Trepp, CRED iQ or Moody's | **Proprietary.** Never fetched or scraped. The import needs the publisher and the link. `internal_only`. |
| `cre_maturities_share`, `cre_maturities_usd_bn` | Mortgage Bankers Association, Commercial Real Estate Survey of Loan Maturity Volumes ([mba.org research page](https://www.mba.org/news-and-research/research-and-economics/commercial-multifamily-research)) | **Proprietary** (a trade association's survey; headline figures in a press release). `internal_only`. |

### Not verified

- **The New York Fed's terms of use for the reference rates.** The address tried answered "Page Not Found". The endpoint itself
  works without a key. Until a principal reads the terms, `sofr` is `internal_only`.
- **Trepp's, CRED iQ's, Moody's and MBA's terms.** Trepp's site refused the session; the others were not opened. They are treated
  as proprietary on that basis, the conservative reading.
- **FRED's missing-value mark.** The API page does not say how a missing observation is written. The parser skips any value that is
  not a number, which covers the "." FRED is known to use.
- **FRED rate limits and storage terms.** The terms page read today sets no number and does not address storing data.
- **A machine-readable Problem Bank List count**, and a stable SLOOS address outside FRED.
- **The FDIC third-quarter 2026 problem-bank figure.** A search surfaced only secondary reports; no figure is stored or shipped.
- **Whether the Treasury feed pages a single year.** Its page says only the "all" period is paged (300 rows a page); one year
  answered 249 rows in one response.
- No adapter was run against the live sites from this code. The parsers are tested against fixtures written to mirror the
  responses seen today.

## 4. The store and the two ways in

`market-evidence/macro.json`: `{ "schema": 1, "observations": [{ seriesId, date, value, sourceUrl, publisher, via, importedBy, importedOn }] }`.

- One figure per series and date. A later import of the same date replaces the earlier one and is returned in `revised`; an import
  dated before the stored one never overwrites it. History is kept, because the changes need it.
- Values are stored as published: a rate of 4.25% is `4.25`. The 10y-2y spread is in percentage points. FDIC rates are computed to
  four decimals.
- Fetched daily series older than `http.keepDailyDays` are thinned to the last observation of each week. Hand imports are never
  thinned.
- A quarterly observation is dated at the quarter-end, except the SLOOS series through FRED, which FRED dates at the quarter's
  first day.

## 5. The brief and the view

`buildMacroBrief({ dir, asOfDate, sector })` returns `series` (each with `status` current, stale or missing, `latest`, `ageDays`,
`change3`, `change12`), `talkingPoints` (`kind` indicator or lens, `use`, `text`, `figures`, `observations`), `gaps`, the rounding
statement and a caveat. With `methods` it carries `method: { element: 'market_brief', version }`.

The **sector lens** is `sectorLens` in `macro-series.json`: rules for `all`, `hospitality`, `multifamily` and `retail`. A rule
speaks only when every series in `uses` is current and its `when` test holds. Its figures are tokens filled from stored
observations. The shipped sentences are a first draft for the owner to rewrite.

`composeMarketView({ macroBrief, submarketBrief, marketPack })` returns three `levels` (macro, metro, submarket), the flat
`talkingPoints` with their `level` and unchanged `use`, `outreachSafe`, `gaps` with their level, both caveats and the method tag.
It refuses briefs for different sectors or dates. A published benchmark for the whole metro is a metro point even inside a
submarket brief. With `marketPack` (`latestPack(dir)`), the metro level adds the pack's bank noncurrent ratio for the Call Report
categories that can hold the sector, and the count and balance of the sector's CMBS loans in special servicing. A suppressed cell
stays unsaid (a note), a pack older than `PACK_STALE_DAYS` is a gap, and every pack point is `internal_only` (publishing the pack
waits for counsel, Q25).

`renderMacroBrief(brief)` and `renderMarketView(view, { use })` are plain text. `use: 'outreach_safe'` prints only message-safe
points (the engagement plan); the default prints everything, each line marked (the underwriting packet).

## 6. For the owner to confirm

Every item is a placeholder in `macro-series.json`:

- `http.userAgent`: the firm's name and web site, no person, no email. The sync refuses until it is filled or passed in.
- `sources.fred.enabled`: after counsel's view (D4) and a key in the firm's name (D3).
- `sofr.use`: `outreach_safe` once the New York Fed's terms are read.
- Each series' `staleDays` and `bounds`, the change tolerances, and `http.minCountShare`.
- The `bank_cre_concentration` definition.
- All wording: each series' `point`, and every `sectorLens` rule's text, test and threshold.
- `PACK_STALE_DAYS` in `src/macro.mjs` (200).
- Whether the improvement loop should score the macro brief under `market_brief` (whose verdicts are about an asking basis) or
  under an element of its own.
