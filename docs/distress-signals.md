# Distress signals: tax delinquency, mechanics' liens, receiverships

Code: `src/distress-signals.mjs` (rules, record, CSV readers, importer), `src/distress-signals-match.mjs` (match, stack, new leads),
`src/sources/distress.mjs` (the one fetch adapter). Rules and the per-county access table: `distress-signals.json`.
Tests: `test/distress-signals.test.mjs`. No prospect data is in this file.

County coverage of foreclosure notices is thin outside a few counties. These are the public tells that show up **before** a lender
lists a loan, and most of them can be pulled by a person in ten minutes even where nothing can be automated.

## 1. What each signal means to a note buyer

| Signal | What happened | Why a note buyer cares | Urgency | Weight [CONFIRM] | Fresh for [CONFIRM] |
|---|---|---|---|---|---|
| Property-tax delinquency | The tax is unpaid | The tax lien primes the first mortgage, so the lender must advance. A lender advancing taxes is a motivated seller. | high | 25 | 120 days from the roll date |
| Mechanics' lien | A contractor recorded a lien for unpaid work | Capex or a PIP stalled; a priority fight is possible. Check title before pricing. | medium | 20 | 365 days |
| Lis pendens | A suit affecting title was filed | Often the first recorded step of a judicial foreclosure. The plaintiff shows who is enforcing. | high | 25 | 540 days |
| Notice of default / trustee's sale | Non-judicial foreclosure has started | The lender is enforcing and there is a hard date. | urgent | 40 | 180 days, or the sale date plus 30 |
| Receivership | A court appointed a receiver | The lender is enforcing, a decision-maker exists, the court sets the timeline. | urgent | 40 | 730 days |
| Open code case | The city opened an enforcement case | Weak alone; with another signal, the owner has stopped maintaining the asset. | low | 8 | 365 days |

Every weight, window and amount bound is a placeholder in `distress-signals.json`, marked `[CONFIRM]`.

**Stacking.** One signal is noise. The score is the weight of each *distinct* fresh signal type on a property, plus 3 for each
further signal of a type already counted (at most two), plus 20 when the lead's loan matures inside 365 days or has matured, plus
15 for the classic stack (unpaid tax + a mechanics' lien + that maturity). Capped at 100. Tiers: `watch` above 0, `elevated` from
40, `strong` from 60. A property with no lead becomes one only at 60 or above. All `[CONFIRM]`.

## 2. Where each signal is published (researched 2026-12-10)

Status is one of `open_data_download` | `manual_export` | `paid_only` | `unverified`. **Only `open_data_download` is ever fetched by
code**, and only one cell earned it. "Basis" says how the cell is known: **read** (the page or file was read on 2026-12-10),
**repo** (carried from `docs/county-playbook.md`, `docs/county-data-build-vs-buy.md` or `docs/data-sources.md`), **search** (a
search result said so; the page itself was not read), **none** (not checked).

"Recorder" covers three signals at once: mechanics' liens, lis pendens, and notices of default / trustee's sale.

| County | Tax delinquency | Recorder (liens, lis pendens, sale notices) | Receivership (state court) | Code cases |
|---|---|---|---|---|
| Travis TX | **open_data_download** (read) | manual_export (repo) | unverified (repo) | unverified (none) |
| Denver CO | manual_export (search) | manual_export (repo) | paid_only (repo) | unverified (search: none found) |
| Arapahoe CO | manual_export (search) | unverified (repo) | paid_only (repo) | unverified (none) |
| Los Angeles CA | manual_export, late signal (search) | paid_only (repo) | paid_only (search) | manual_export, City only (read) |
| Maricopa AZ | paid_only (repo) | manual_export (repo) | manual_export, lookup only (repo) | unverified (none) |
| Pinal AZ | manual_export (search) | paid_only (repo) | unverified (none) | unverified (none) |
| Clark NV | manual_export (read) | manual_export (search) | unverified (none) | unverified (search) |
| San Diego CA | manual_export (search) | manual_export (search) | unverified (none) | unverified (search: stale) |

Federal courts: **unverified**. PACER charges per page and has no free list of new receiverships. CourtListener's RECAP API needs an
account token and holds only dockets its users bought; its help page does not document a filter by nature of suit or filing date,
and its API terms were not read.

### Travis County, TX

- **Tax — open_data_download.** The Tax Office publishes a "Tax Delinquent" file as CSV (about 1.6 MB) and XLSX at
  [tax-office.traviscountytx.gov/pages/property.php](https://tax-office.traviscountytx.gov/pages/property.php); the page says
  "These data files are refreshed once every business day." It is listed on the county's
  [Open Data page](https://www.traviscountytx.gov/open-data), which describes open data as "freely available, machine-readable".
  The files are "'working' documents ... not warranted for any other use"; the
  [county disclaimer](https://www.traviscountytx.gov/disclaimer) lets anyone "view, copy or distribute" the information unmodified.
  No clause on automated access was found. The tax-office host serves no robots.txt of its own (the request redirects) and
  `www.traviscountytx.gov/robots.txt` does not disallow the file's path. The header row was read (31 columns, recorded in
  `distress-signals.json`); **no data row was read or kept**.
  Not verified: what each `Property Type Code` means (the layout is a PDF that could not be read here), so no commercial filter
  runs on this file; whether `Account #` equals the appraisal district's parcel number (if not, these rows match leads by owner
  entity, not by parcel). A second, 245 MB file (current year and prior-year delinquent) is not used.
- **Recorder — manual_export.** County Clerk Public Records Search (GovOS). Its terms were not read, so nothing reads it by code.
  The Clerk sells a "Daily Real Property Information on CD" for $10 ("Call for Bulk Data Requests").
- **Court — unverified.** The District Clerk has an online case search; no list of new receiverships was found. Texas's
  re:SearchTX needs an account and is not used.

### Denver, CO

- **Tax — manual_export.** The [Treasury page](https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Department-of-Finance/Our-Divisions/Treasury/Property-Taxes/Real-Estate-Delinquent-Taxes-and-Tax-Lien-Sale)
  says the unpaid-tax list is posted on the auction website in parcel order from mid-October and published in the Denver Post in
  September (2025 dates; the 2026 dates and the list's file format were not confirmed).
- **Recorder — manual_export.** Online search; no bulk program found. State law allows a daily bulk subscription
  (C.R.S. 30-10-101(2.5)). The Public Trustee moved its foreclosure system to GTS on 2026-05-01 (a search result).
- **Court — paid_only.** Colorado's docket search is about $5 a name. No list by case type.
- **Code — unverified.** A search found no open code-enforcement dataset.

### Arapahoe County, CO

- **Tax — manual_export.** The Treasurer's [Tax Lien Sale page](https://www.arapahoeco.gov/your_county/county_departments/treasurer/tax_lien_sale/index.php)
  links "Tax Lien Sale Files": a viewable file offered only up to three weeks before the sale (the 2026 sale was online on
  November 5). Its format was not confirmed; the files page answered 404 to a direct read.
- **Recorder — unverified.** The records site needs a (free) account and the account terms were not read, so it is not used.
- **Court — paid_only.** As Denver.

### Los Angeles County, CA

- **Tax — manual_export, and late.** The [Treasurer and Tax Collector](https://ttc.lacounty.gov/) posts a PDF property list per
  auction ([example](https://ttc.lacounty.gov/wp-content/uploads/2023/03/2023A-auction-property-list.pdf)). Only parcels already
  subject to the power to sell are on it (tax-defaulted for years), so this is not an early tell. No free list of newly delinquent
  parcels was found. **Do not use the Chapter 8 web portal**: its terms limit it to public agencies, taxing agencies and nonprofits.
- **Recorder — paid_only.** No online access to records or indexes; in person at Norwalk, or a vendor.
- **Court — paid_only.** The Superior Court's [civil name search](https://www.lacourt.ca.gov/paos/v2web3/CivilIndex/Search)
  costs $4.75 a search and cannot search for receiver appointments.
- **Code — manual_export, low value.** The City of Los Angeles publishes
  [open code-enforcement cases](https://data.lacity.org/City-Infrastructure-Service-Requests/Building-and-Safety-Code-Enforcement-Case-Open-N-/u82d-eh7z)
  on Socrata (case number, address parts, date, case type, PIN). Its metadata states **no licence**, so it has no adapter. It has
  no owner name and its parcel field is the City's PIN, not the Assessor's AIN, so rows cannot be matched to a lead yet.

### Maricopa County, AZ

- **Tax — paid_only.** Treasurer research material: delinquent list CD035 $375, tax-sale list CD055 $25 each January, weekly
  activity CD05 $2,500 (`docs/county-playbook.md`, checked November 2026). The
  [price list](https://www.treasurer.maricopa.gov/PDFs/ResearchMaterial.pdf) answered HTTP 530 on 2026-12-10, so prices were not
  re-read. **CD055 at $25 is the cheapest useful purchase in this whole table.**
- **Recorder — manual_export.** The Recorder lists documents by code and date (ML, LP, NS); the index has no parcel number and no
  amount. Automated scraping of the search is not allowed (`docs/county-data-build-vs-buy.md`); the bulk route is
  `docs/origination-maricopa-recorder.md`.
- **Court — manual_export, lookup only.** Search by party or case number; no receivership case type; the Clerk blocks scripts.

### Pinal County, AZ

- **Tax — manual_export.** The Treasurer's [Tax Lien Sale page](https://treasurer.pinal.gov/ParcelInquiry/Main/TaxLienSale) offers
  "a list of tax liens available for purchase". The page answered **HTTP 403 to an automated read**, which is treated as the county
  not wanting automated clients. The list is prepared by December 31 (A.R.S. 42-18106); the sale is each February.
- **Recorder — paid_only.** A CD/FTP product at $150 a month (`docs/county-playbook.md`); layout and agreement not confirmed.

### Clark County, NV

- **Tax — manual_export.** The Treasurer's annual [Notice of Delinquent Taxes](https://www.clarkcountynv.gov/government/elected_officials/county_treasurer/notice-of-delinquent-taxes-nrs-361-565)
  (NRS 361.565) is a PDF with parcel number, owner of record and amount. The link the page calls a spreadsheet is also a PDF.
  A PDF is not bulk data, so there is no adapter.
- **Recorder — manual_export.** Online search shows summaries. The FTP index subscription is paid ($394 to $457 a month on the
  2020 schedule); its agreement was not read.

### San Diego County, CA

- **Tax — manual_export.** The [Treasurer-Tax Collector](https://www.sdttc.com/) posts the default list and auction notices as PDFs
  ([example](https://www.sdttc.com/content/dam/ttc/docs/taxcollection/Notice-of-Property-Tax-Default-Delinquent-List.pdf)). The
  County Auditor [sells the defaulted tax roll](https://www.sandiegocounty.gov/content/sdc/auditor/trdf.html) as a file for $86.
- **Recorder — manual_export.** [Official Records search](https://arcc-acclaim.sdcounty.ca.gov/search) by document type and party,
  index updated daily. Terms not read; no bulk product found.
- **Code — unverified.** The City's open dataset stops at cases closed by 2018.

### What was not verified

- Every "search" cell: the fact came from a search result's summary, and the page itself was not opened.
- No recorder search portal's terms of use were read in this pass. All are treated as closed to automation.
- State-court access in Travis, Clark, San Diego and Pinal was not researched beyond the repo's earlier notes.
- Code-enforcement data in Austin, Denver, Phoenix, Las Vegas and San Diego was not researched properly.
- Lien lifetimes (how long a mechanics' lien or a lis pendens stays effective) differ by state and were not researched; the
  freshness windows are placeholders.

## 3. How to pull each one by hand

The exact steps per county are in `distress-signals.json` (`counties.<fips>.access.<channel>.howTo`) and print with
`outbound signals sources`. The pattern is always the same:

1. A principal opens the county page in a browser and exports or copies the list to a CSV **outside the repository**.
2. For a PDF (Los Angeles, Clark, San Diego): copy only the rows whose owner is a company. Do not transcribe homeowners.
3. `outbound signals import --type <type> --county <name> --from-file <path> --source "<where it came from>" --by <name>`,
   with `--roll-date YYYY-MM-DD` for a tax list that has no date column.

Columns the reader understands (any order, any capitalisation, a title block above the header is fine):

| Field | Headers it accepts (examples) |
|---|---|
| Parcel | APN, AIN, Parcel No., Parcel Number, Account #, PIN, Schedule Number |
| Situs | Situs Address, Property Address, or Street Number + Street Name + Property Zip |
| Owner | Owner Name, Owner of Record, Taxpayer; for recorder exports Grantor, Trustor, Defendant, Borrower |
| Amount | Delinquent Total, Amount Due, Lien Amount, Original Principal, Unpaid Balance |
| Date | Recording Date, Recorded Date, Filed Date, Date Filed, As Of |
| Document | Instrument #, Document Number, Recording Number, Reception No., Case No., Cause # |
| Other party | Claimant, Grantee, Plaintiff, Beneficiary, Lender; Receiver |
| Class | Land Use, Property Class, Property Type, Use Code |
| Sale date | Sale Date, Trustee Sale Date, Auction Date |

## 4. What is kept and what is dropped

**People.** These rolls list natural persons, and this platform targets commercial entities only.

- A row is kept only when its owner's name carries an entity word as a whole word (LLC, LP, Inc, Corp, Ltd, Trust, Partners,
  Holdings, Properties, Bank and so on; the list is `entityWords`).
- A name with a personal marker (Family, Living, Revocable, Estate, Trustee, et ux) is a person and is dropped, unless it also has a
  corporate suffix (`SMITH FAMILY HOLDINGS LLC` is a company).
- Words that are also surnames or ordinary words (Church, Center, Inn, Hotel, Plaza) are deliberately not entity words.
- `DOE JOHN TRUST` (TRUST and nothing else) is kept while `keepBareTrusts` is true. It may still name a person: `[CONFIRM]`.
- A lien claimant, plaintiff or receiver who is a person is blanked; the entity-owned record is kept.
- A dropped row leaves a count and nothing else. An owner's mailing address is never read.
- The cost: a commercial owner whose name has no entity word is missed. A missed signal, never a stored homeowner.

**Commercial filter.** Where the export has a land-use or class column in words, a non-commercial class is dropped even when an
entity owns it, and a hotel, apartment or retail class sets the sector. A bare county code (Travis's `Property Type Code`) matches
nothing and is kept as class unknown on the strength of the entity owner; `--commercial-only` drops those too. A row with no owner
at all (a city code case) is kept only when its class is commercial.

**Plausibility.** An amount outside the signal's bounds is dropped (tax $5,000 to $5M; mechanics' lien $10,000 to $25M;
`[CONFIRM]`). A tax row needs an amount; a recorder row does not, because recorder indexes rarely carry one. A date that cannot be
read, or is in the future, drops the row.

**Dedupe.** A recorded document is one record by its instrument or case number, however often it is exported. A tax-roll row is
one record per parcel, replaced by a newer roll and never by an older one.

**Store.** `signals/<county fips>.json` in the private data folder; `audit.jsonl` gets one counts-only line per import.

## 5. Matching and stacking

`matchSignalsToLeads` matches by parcel number first (punctuation ignored), then by normalized owner entity in the same county.
A lead with no county falls back to its metro and the match is marked `low` confidence. Two different parcel numbers never match,
whoever owns them.

`applyStacksToLeads` returns new lead objects with `signalStack` attached. `signalsToLeads` groups the unmatched signals by
property and returns a lead for each stack at or above 60, with `holderKnown: false`, for the Ownership Detective. A beneficiary or
plaintiff named on a notice is passed as `recordedLender` (to verify), never as the current holder.

### What the morning desk reads today, and the change it needs

`computeTimingTriggers` takes `maturityDate`, `foreclosureSaleDate`, `lastTouchDate`, `holderKind`, `paymentStatus`. So today:

- **Works with no change:** a notice of trustee's sale fills `foreclosureSaleDate` and `paymentStatus: 'in_foreclosure'` on a lead
  that had neither. Pass `applyStacksToLeads(...).leads` as `leads` to `buildMorningDesk` and the sale date drives urgency.
  A lead from `signalsToLeads` with a known sector lands in the Ownership Detective queue (tested).
- **Does not reach the desk yet:** tax delinquency, mechanics' liens, lis pendens, receiverships and the stack score. None of the
  desk's inputs can carry them.

The change (not made here; `src/sourcer-desk.mjs` belongs to another build):

1. `computeTimingTriggers`: accept `signalStack = null`. After the payment-status block: if `signalStack?.tier === 'strong'`, raise
   `urgency` from `normal` to `high`; for any tier but `none`, push `...signalStack.desk.signalTriggers` onto `triggers`.
2. `screenBasis60s`: accept `signalStack = null` and pass it to `computeTimingTriggers` (the existing +10 for `high` then applies).
3. `buildMorningDesk`: pass `signalStack: raw.signalStack ?? null` to both calls and put `signalStack` on the evaluated item.
   When `dir` is given, run `applyStacksToLeads` over the collected leads with `readSignals({ dir, asOfDate })`, and append
   `signalsToLeads(...).leads`.
4. `buildMorningDesk` bucket loop: a lead with `sourceKind: 'distress_signal'` and no sector fails the buy-box screen
   ("Sector unknown") and lands in "passed". It should go to the Ownership Detective queue with "sector" as its first gap.
5. `collectLeadsFromDir`: carry `county` (fips) and `apn` on county-notice leads when the document has them. Without them every
   match falls back to owner entity within the metro, at `low` confidence.

## 6. The one fetch adapter

`fetchDistressSource({ dir, sourceId: 'travis_tax_delinquent', decision, ... })`. Three gates refuse before any request:

1. The rules must name the source `open_data_download`, `verified`, with this adapter. Every other county and signal refuses with
   the steps to pull it by hand.
2. A principal's recorded decision on the county's terms: `{ enabled: true, decided: "A principal's decision of YYYY-MM-DD: ..." }`,
   as the City of Austin and Denver adapters require. Proposed home: `config.json` `distressSignals.travis_tax_delinquent`.
3. One pull per 20 hours: the county refreshes once a business day.

Then one request (5-second pacing on a retry, a 12 MB cap, redirects only to the same host, a neutral User-Agent), a strict header
check (the county changed this layout on 2024-05-13; a missing column fails the run rather than misfiling a number), and the same
importer as a hand import. The file is the whole county roll: it is parsed in memory, only entity-owned rows inside the amount
bounds are stored, and the response text is never stored, logged or returned. One line in `sources/runs.jsonl`.

## 7. Not built

- No adapter for anything but the Travis tax file.
- No PDF reader for the Los Angeles, Clark or San Diego lists: a person copies the commercial rows.
- No county use-code maps (Travis type codes, Maricopa legal classes), so no commercial filter on files that carry only codes.
- No join from a tax account number or a city PIN to an assessor parcel number.
- No federal or state court reader.
- The morning desk does not read stored signals until the change in section 5 is made.
