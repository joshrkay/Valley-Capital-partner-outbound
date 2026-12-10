# City of Austin construction permits and new supply

What this is: for a deal in Travis (48453), Williamson (48491) or Hays (48209) county, the deal page shows what the City of Austin's public permit dataset ("Issued Construction Permits", data.austintexas.gov, dataset `3syk-w9eu`) says about (1) the building permits stored at the deal's street and number, and (2) the new building permits the City issued in the deal's ZIP, by year. It is **display only**: nothing here is part of the grade (`dealgrade.json` is untouched; `test/austin-grade.test.mjs` pins its rule hash `2ceea7ba37310cc2` and its file hash, and a deal's grade with and without these documents), no deal field was added, and nothing is saved on a deal.

## The pull is OFF

**No request of any kind has been made to the City's service by this build, by its tests or by the code as it ships.** Everything is built and tested against a fake service (`test/austin-fake.mjs`). The facts below marked Checked were read by the planner in the dataset's metadata and in aggregate counts on 2026-12-10 and are carried here unchanged.

- The dataset's licence is "Public Domain U.S. Government" (`USGOV_WORKS`). Its description opens with a link to the City's Open Data Terms of Use, which a principal has not recorded a decision on and which this tool has **not read**. `robots.txt` was not re-read either.
- So the network pull and `--spike` ship OFF. They refuse, **before any request**, with one sentence: "A principal has not recorded a decision on Austin's terms, so nothing was requested."
- A principal turns them on by recording a decision in **`config.json`, under `place.austin`**: `enabled: true` and `decided: "A principal's decision of YYYY-MM-DD: ..."` (the text must start that way, with a real calendar date and some text after the colon; "2027-99-99", and a decision with nothing after the colon, are refused like no decision). Absent, `false`, or `enabled` without such a text all refuse. **No environment variable opens it** (a test sets some and shows nothing is requested).
- `outbound sources run austin --from-file DIR` reads a download the owner saved by hand and is **not** gated (see below).
- There is no worker job, migration or workflow step for Austin. The pull is run from the command line only.

## The owner's steps

1. Read the City's Open Data Terms of Use and `robots.txt`, and decide whether the dataset licence is enough.
2. Record the decision in `config.json` under `place.austin`.
3. Run `outbound sources run austin --spike`. It makes five requests (the metadata, the permit count, the latest issue date, one page of 50 rows and one grouped answer cut at 50) and prints shapes only: the field names the rule file lists, counts, how many sampled values fit each strict pattern, and the years the sample spans. It settles what is Unconfirmed below (whether the City accepts the query form, and what a row's values look like). It writes nothing.
4. If the shapes fit, run `outbound sources run austin`. About 19 requests (five guard requests, about ten pages of 5,000 rows, three grouped answers, the metadata again), one every 1.5 seconds. A run whose stored update time is the dataset's is quiet (five requests).
5. Check the counts the run prints and the state document, then confirm or change the values in `austin.json` marked **[CONFIRM]** (the user agent, the size caps, `permitYears`, `remodelMinSqft`, the supply buckets, the stale-after days).

If a first pull is over `maxStoredBytes` (6,000,000), it is refused with counts and stores nothing; the sentence names the remedy (raise the cap in `austin.json`, or set `permits.remodelMinSqft` above 0 so that only Remodels of at least that many square feet are requested).

## What is requested, and what is never

One host, `data.austintexas.gov`; every request is a GET with only the keys `$select`, `$where`, `$group`, `$order` and `$limit`, with spaces written `%20`. The request list is a function of `austin.json` and the clock's year alone (`src/austin.mjs`, `requestProblems` rebuilds each request from its kind, year and an integer and refuses anything that is not exactly that). **Nothing about a deal is in any request**: the match of a deal to permits is made locally, against stored documents. The user agent is "Public-data research client".

- The metadata (`/api/views/3syk-w9eu.json`) with no parameters.
- A count of all rows, a count of the permits the filter selects, `max(issue_date)`, and the list of new-building permit classes.
- Pages of permit rows, keyset on `project_id` (5,000 a page, `project_id > N`, ordered ascending), asking only for: `project_id`, `permit_number`, `issue_date`, `calendar_year_issued`, `permittype`, `permit_class_mapped`, `permit_class`, `work_class`, `status_current`, `housing_units`, `total_new_add_sqft`, `remodel_repair_sqft`, `total_job_valuation`, `certificate_of_occupancy`, `original_address1`, `original_zip`.
- Three grouped answers (sums run by the City, so no row-level data comes with them): new building permits by ZIP, year and class (for the supply figures), the implausible ones by ZIP and year, and the building permits by ZIP and jurisdiction (for the coverage warning). They also use `jurisdiction`.
- The filter for the permit rows: building permits (`BP`) whose mapped class is "Commercial" (which includes buildings of three or more housing units), issued in `permitYears` calendar years before the current one or in the current one, with work class New, Addition, Addition and Remodel, Remodel or Shell.
- **Never requested, never stored, never shown**: every contractor column (trade, company, name, phone, address, city, ZIP), every applicant column (name, organization, phone, address, city, ZIP), `description`, `legal_description`, `permit_location` (labelled "Project Name" by the City, so it can hold business or person names), `tcad_id` (the appraisal district's parcel number), `latitude`, `longitude`, `location` and `link`. A test lists the exact fields every request names, checks that no request matches the never-pattern or names a never-field, and shows that a hostile response carrying all of them on every row stores none of it.
- **The metadata body is read through a whitelist.** Its columns carry a block of the most frequent values, which holds names. The reader takes only the dataset id, the licence, its text's length and SHA-256, the update time, and each requested column's name and type; every other part of the body is dropped unread and never stored, printed or logged. A test plants names there.

## What is stored, and how each field is checked

No text from the service is stored unless it is **a value from a closed list in `austin.json`** or **a code that matches a strict shape**; anything else is stored as the fixed marker "not on the list" and counted per field in the state record, or as the word "unreadable". The page explains the marker with one line when one is visible.

| Field | How it is checked |
|---|---|
| `permit_number` | Strict shape: four digits, a dash, six digits, a space and `BP`. It is **not** run through the email-and-phone check (its ten digits would read as a phone number). Not matching: the row is dropped (reason: permit number). A permit number is stored once (the first by project id). |
| `issue_date` | Strict shape `YYYY-MM-DDT00:00:00` (with an optional `.000`), a real calendar date; it must equal the `calendar_year_issued`; a date after the pull date is unreadable. A **blank date counts as unreadable** (reason: date). Dates before the first year kept are dropped by design. |
| `permit_class` | A code by shape (`C` or `R`, a dash, an optional space, three or four digits), stored as for example `C105`; the words after it are never stored. A value of another shape is the marker. The label shown beside a code comes from `permits.classLabels` in the rule file, never from the service. |
| `work_class` | Must equal an entry of `permits.workClasses`. A row with another value is dropped (reason: type or class). Stored as the list's own text. |
| `status_current` | From the closed list `permits.statusCodes`, stored as its one letter; anything else is the marker. |
| `certificate_of_occupancy` | From the closed list `permits.certificate` (Yes, No); anything else is the marker. |
| `permittype`, `permit_class_mapped` | Must equal the rule file's values or the row is dropped (reason: type or class). Not stored. |
| `housing_units`, `total_new_add_sqft`, `remodel_repair_sqft`, `total_job_valuation` | A string of digits (one optional decimal part), within bounds (1,500 units, 3,000,000 square feet, 5,000,000,000 valuation). A negative, signed or out-of-range value is "unreadable". **Zero is stored as not recorded**: the page shows "not recorded", never 0. |
| `original_address1` | Read by Austin's own front door to the shared street reader (see below) into number, number suffix, direction, name, type, post direction and unit; **the address text itself is not stored**, only the parts, each of which must fit its own strict pattern. Text that looks like an email address or a phone number is unreadable, and text with no street number has no street: the row is dropped (reason: address). **What the street-name part can hold, exactly:** one to five words of capital letters, digits, a hyphen or a slash (a Texas road word and its number are joined with hyphens, for example `RM-920`); no "&"; no word on `streetName.businessWords` (LLC, INC, LTD, CORP, CO, LP, LLP, PLLC, SONS, HOLDINGS, TRUST, GROUP, PARTNERS, PLUMBING, ELECTRIC, CONSTRUCTION, BUILDERS, HOMES, SERVICES and similar, [CONFIRM]); no word on `streetName.unitWords` (STE, SUITE, UNIT, APT, BLDG, FL, RM and similar); not empty and not only a direction; and a unit that is only a street word (WAY, ST, N ...) is refused too, because the reader then cut the street's own type off. A row that fails any of this is dropped as an address, counted under the same drop guard, and its text is never stored. **This is a shape, not a proof**: free text made of ordinary words (one that is not a business word) up to five words long would pass, and a real street with a listed word in its name is dropped (a missed permit, never a wrong one). |
| `original_zip` | Exactly five digits; blank or anything else gives a site with no ZIP, counted. |
| `jurisdiction` | Compared with the lists in `supply.jurisdictions` to count the share of the City's permits that sit in the full-purpose or limited-purpose area; never stored. |
| `project_id` | Paging only, never stored. |

- **Parse guard (a drop guard per reason).** If more than `maxDropShare` percent (2, [CONFIRM]) of the permit rows read are dropped for any one parse reason (an unreadable permit number, an unreadable or blank date, an address that cannot be read, or a type or class the request did not ask for), the build is refused with counts and nothing is stored. The same for the grouped supply rows (an unreadable number, year or class). Drops by design (before the first year kept, a repeat of a permit number, a blank ZIP) are counted and never refuse. A pull that stores no permit at all is refused.
- **Grouped answers.** A grouped answer that repeats a group, an answer for new permits that is empty while the ZIP list is not, and a sum of housing units that is not a whole number each refuse the build in plain words and store nothing.
- **Shrink guard.** A stored permit count that would fall by more than `maxRowDropPercent` (2) against the previous pull is refused.
- **Valuation is shown per permit and never added up.** (The planner found the column's sums unusable: the column's largest single value is 8.1 billion dollars.)
- **Hotel `housing_units` is never shown as rooms.** The supply figures for hotels are floor area only.

Documents (`place/austin/`): `permits/NN.json` (64 shards by a hash of the street's name; sites, each with its permits newest first), `supply/NNN.json` (one per ZIP three-digit prefix: per ZIP, cells of year, bucket, permits and amount; the share of permits by jurisdiction; the implausible permits by year) and `state.json` (counts, bytes, the pull id, the City's update time, the latest issue date, the first year kept, the ZIP list, which parts are loaded; **written last**). A whole replace on every pull, each document carrying the pull id. A page uses only documents whose pull id matches the state's.

Estimated size: 45,220 permit rows at about 100 bytes, sites, and the supply cells, **about 4.5 to 5.6 million bytes** (**Unconfirmed until a first pull counts the sites**), under the 6,000,000 cap.

**If a pull is cut off.** Every failure before the first write (a refused response, a changed licence, a count outside the window, a refused size) leaves the old store as it was. A failure **during** the write (the process dies after some shards and before the state document) leaves shards that carry the new pull id and a state that names the old one: the page then says "Some of these figures are being refreshed: a stored document is from another pull than the state record. Try again in a few minutes. If this is still here later, the Austin tables need pulling again." The old store is **not** usable in that window; nothing is guessed from the mixed documents.

## Guards

- Before any data request the pull reads the metadata: the dataset id, the licence, and the length and SHA-256 of the description text must equal `austin.json`'s, or it stops with "The City's terms text changed; read it again. Nothing was requested beyond the metadata." Each requested field must exist with its expected type.
- The count of permits the filter selects must lie in `rowCountWindow` (20,000 to 120,000, [CONFIRM]), and every permit class the supply figures count must still exist, or the pull stops (a renamed mapping or class is caught here).
- Paging is keyset on `project_id`; the rows read must match the count within `maxRowDropPercent`; the update time is read before and after, and if it moved the pull retries once, then refuses. A grouped answer as long as its limit is refused (it may be cut short). A response that is not the expected shape (an error in a 200, a repeated or out-of-order project id, a retyped field, a body over `maxBytes`, a redirect to another host) is refused and nothing is stored, and no text of a response reaches a message, a log or the console.

## The supply figures

The supply summary is its own small set of documents, from the City's sums, because the stored permit rows cover commercial building permits only (no houses), drop rows with no usable address, and include voided and withdrawn permits.

- **Definition (all [CONFIRM], in `austin.json` `supply`).** Building permits, work class New, by the ZIP and the year issued, from the first year kept. Buckets: housing units in buildings of 3 or more (C-105, C-104, C-106); housing units in houses, two-family buildings and secondary apartments; and the floor area (the permit's new additional square feet) of retail, office, hotel and other commercial classes. Left out: parking garages, structures other than buildings, hospital, school, church and public-works classes, the floor area of mixed use, hotel units, and Shell permits.
- **Status.** Voided, withdrawn, aborted and every cancelled permit are left out. Expired permits and permits with no status recorded are counted.
- **Caps.** A permit over 1,500 units or 3,000,000 square feet is left out of the sums and counted separately; the page says how many in the years shown.
- A permit is not a finished building, and the City's file is not all new building in the ZIP: it does not hold permits other cities or counties issue, and a ZIP often reaches past the City limits. The page says so, and warns when less than 90 percent of the City's building permits in the ZIP since the first year kept were in its full-purpose or limited-purpose area.
- A group with a permit count and no figure for its bucket (no sum of units, or no floor area) is stored as a count of permits with no figure: the page shows "figure not recorded" (or how many permits had no figure), never "0 units". Zero is shown as zero only for a year with no permit or a figure the City gave as 0; the newest year is marked part-year with the latest issue date.

## The match and what the page shows

Local, on stored documents, with `src/streets.mjs` (the pure street reader) and `austinFor` in `src/austin.mjs`.

- **Which deals are Austin deals.** The deal's county is 48453, 48491 or 48209; with no county, the metro is 12420 (Austin-Round Rock). A county that is not on the list is not applicable even in that metro (Bastrop and Caldwell lie in it). The city text is never used. A deal in Round Rock or Cedar Park is in Williamson county, so it loads and then finds no match.
- **Order of reads.** The deal's own county and metro are read first, in a load of `deals/` alone. `dealAustinLoads` then names exact paths only for an Austin deal (the state document, the street's shard if the street has a number, and the ZIP's supply document if the ZIP has five digits). A deal that is not an Austin deal loads nothing from `place/`, and no load holds both `deals/` and `place/`.
- **Exact and "may match".** A site is **exact** when the number, name, direction and street type are all equal (and, when the deal has a ZIP, the ZIP). A direction or type missing on one side, a letter on one side only, a typed range, or a site with no ZIP while the deal has one, is **loose**, and is shown as "may match", never as the deal's own. Different road numbers are different streets, for the forms Austin reads itself: RM, RR and FM with a number, RANCH ROAD with a number, and RANCH TO MARKET and FARM TO MARKET (with or without RD or ROAD) with a number, each kept together with its number as one street name (so the number can never become a unit and can never be lost), plus the forms the shared reader already knows (HWY, HIGHWAY, ROUTE, RTE, US, SH, IH, I, SR, CR, COUNTY ROAD with a number). Two spellings of one road (for example RM 920 and RANCH ROAD 920) are different names and do not match: a missed match is acceptable, a wrong one is not. A name that is empty or only a direction is never a match. The same reading is used for a stored address and for a deal's typed street. A nearby number or a similar name is never a match. Nothing is picked for the principal, and nothing is saved on the deal.
- **ZIP.** A site in another ZIP than the deal's is not shown; the page says how many permits at the same street and number sit in other ZIPs. With no ZIP on the deal the match is on street and number alone and the page says so.
- **Unit.** A unit or suite typed on the street never narrows silently: every permit at the address is listed, with its unit in the last column, and the page says so.
- Newest first, at most 100 permits per site and 12 sites, with a count by work class and "and N older permits not listed".
- **Highway addresses.** `src/streets.mjs` has no entry for some Texas road words (FWY, EXPY, SVRD); both sides are read the same way, so equal text matches, but a spelled-out variant will not. About one address in eight in the permit rows is highway-style, so expect more "no match" there. The shared table is **not** changed in this slice, because a change could move Denver's shard numbers.

A damaged state record (no first year, no parts) or a permit shard that is missing or damaged reads as "The stored Austin figures could not be read, so nothing about Austin is shown." (every shard is written on every pull, so a missing one is damage, not "no match"). A typed street the reader cannot read as a number and a name says "The street could not be read as a street number and a name, so no permit was searched."; only a street with no number says it has none. A file over `importMaxBytes` that leaves nothing to import says so, with its size limit.

The panel draws a section only for an Austin deal. A deal in Texas or in the Austin metro that is not one gets one line (the county is not one of the three, or "Add the county under Inputs"); any other deal gets nothing. A damaged or missing `austin.json` never crashes a page: a Texas or Austin-metro deal gets one sentence, any other deal nothing (`web/test/deals-austin.test.mjs` runs this in a child process on a damaged copy of the engine).

Words the page shows are in `web/lib/deals-austin.mjs`, pinned by a test: the City's own words ("The data provided are for informational use only and may differ from official department data."), the credit and source line, the notes on permits and supply, and a sentence for each case with no figure (not loaded, not applicable, no county, no street, no street number, no match, several matches, being refreshed, stale, could not be read).

## Marks: Checked, Unconfirmed

| Fact | Mark |
|---|---|
| Dataset id `3syk-w9eu`, 78 columns and their types, licence `USGOV_WORKS`, attribution, the description (1,184 characters, SHA-256 `ea25aa15cf604b0d93bc115cdb2bdb9efd1f4177aff2f38754d07887d1bde7a5`), 2,388,826 rows on 2026-12-09, the update time | Checked |
| `project_id` is unique and never null; `$order=project_id ASC` with `project_id > N` works; a grouped query with `$limit=50000` returned 1,818 rows | Checked |
| 45,220 rows pass the permit filter; 99.95 percent have an address and ZIP; most ZIPs fall in 78600 to 78799 | Checked (aggregate counts) |
| The City's Open Data Terms of Use, `robots.txt` today, any rate or app-token rule | Unconfirmed (unread) |
| The form of a data row's values: address text forms, whether permit-number characters are all digits, unit forms | Unconfirmed (no row was read) |
| Whether a page of 5,000 rows is accepted, and whether a spaces-as-`%20` query string and `not like` in a where text are accepted | Unconfirmed (the spike settles it) |
| Whether `housing_units` on a hotel permit is a room count | Unconfirmed; it is never shown as rooms |
| The number of distinct sites, and so the stored size | Unconfirmed until a first pull |
| The supply buckets, the caps, the status rule, the 90 percent coverage warning, `permitYears`, `remodelMinSqft` | [CONFIRM]: a principal's calls |
| The format of a hand download for `--from-file` | Unconfirmed |
| Texas road words missing from the shared street table | Open question (see above) |

## The file import

`outbound sources run austin --from-file DIR` reads a download the owner saved: a JSON array of permit rows or a CSV whose header uses the dataset's field names, and optionally the three grouped answers as JSON arrays (one with `permit_class`, one with `jurisdiction`, one with only a year). It is **not** gated, makes no request, reads only the allow-listed columns (every other column is dropped unread), does not follow a symbolic link (skipped and counted), and **skips, without opening it, any file larger than `importMaxBytes`** (50,000,000): an export of the whole table must be filtered by the owner first. A permits-only import leaves the supply part unloaded, and the state says which parts are loaded. The same filters, strict parsers, drop guards and cap as a pull. The format of a hand download is Unconfirmed: what does not fit is read as "unreadable" or dropped and counted.

## Who can read these documents

Only the Austin pull's own lists (`LOADS.austin`, `LOADS.austinState`) and the deals page's exact-path load (`dealAustinLoads`). No model-facing step, scoring, the triage, routes or a deletion request loads `place/`. A deletion request needs no change: Austin adds no deal field and stores no parcel number. The deal-side files import the pure `src/austin.mjs` and `src/place.mjs`, never `src/sources/austin.mjs` (which makes requests); `test/austin-handoff.test.mjs` and `test/deals-handoff.test.mjs` scan for it.

## A later grade component (not built)

A later place component could be "new supply pressure": permitted housing units in buildings of 3 or more in the deal's ZIP over the last three full years, against the ZIP's housing units from the Census area store, with a weight and thresholds as placeholders; missing (not zero) for a ZIP not covered, and imprecise when the ZIP straddles other cities. It would change the rule hash, so it gets its own commit, its own pin and a note in `docs/underwriting.md`.

## Commands

    outbound sources run austin [--force]       refuses until place.austin records a decision
    outbound sources run austin --spike         the same; when allowed, prints shapes only and writes nothing
    outbound sources run austin --from-file DIR import an owner-run download (not gated; named columns only)
