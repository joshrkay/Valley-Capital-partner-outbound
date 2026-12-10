# Denver parcel facts and commercial construction permits

What this is: for a deal whose county is Denver (08031), the deal page shows what the City and County of Denver's assessor layer and commercial construction permit layer say about the property: class and use, zoning, year built, building and land area, units, appraised and assessed values, the last sale, and the commercial construction permits of the last ten years. It is **display only**: nothing here is part of the grade (`dealgrade.json` is untouched, and a test pins its rule hash and a deal's grade with and without these documents). Cross-check lines set the City's figures beside what the deal says, only when both sides exist.

## The pull is OFF

**No request of any kind has been made to Denver's service by this build, by its tests or by the code as it ships.** Everything is built and tested against a fake service (`test/denver-fake.mjs`).

- The licence text on the City's items is a disclaimer and indemnity only. It neither grants nor bars automated or commercial use, and it states no attribution. Denver's own terms page was **not read**: its host was refused by the network this was written on, and nothing was worked around. Esri's terms for the hosted service are unread too.
- So the network pull and `--spike` ship OFF. They refuse, **before any request**, with one sentence: "A principal has not recorded a decision on Denver's terms, so nothing was requested."
- A principal turns them on by recording a decision in **`config.json`, under `place.denver`**: `enabled: true` and `decided: "A principal's decision of YYYY-MM-DD: ..."` (the text must start that way). It mirrors how a decision is recorded for a county source (`counties.sources.<id>`: `enabled` plus `decided`). It sits under `place`, not under `counties.sources`, because the county-source code would pick up anything listed there. Absent, `false`, or `enabled` without a `decided` text all refuse.
- `outbound sources run denver --from-file DIR` reads a download the owner saved by hand in DIR and is **not** gated. It reads only the allow-listed columns (a JSON query response or a CSV with the layer's field names); owner and other columns are never read. The format of a hand download is **Unconfirmed**: what does not fit is refused or stored as "unreadable".
- There is no worker job, migration or workflow step for Denver. The pull is run from the command line only.

## What is requested, and what is never

Layer 245 (parcels, item 7c53bd0894134e80ae1e478c0789bf49) and layer 317 (permits, item 4e2cf20443e14710bbb4311126a4362c), both on `services1.arcgis.com`. The request list is a function of `denver.json` alone; its `where` text is one of two fixed forms and an integer. Nothing about a deal is in any request.

- Parcels, requested: OBJECTID (paging only, not stored), SCHEDNUM, the situs address parts (number, suffix, pre-direction, name, type, post-direction, unit type and ident, ZIP), PROP_CLASS, D_CLASS, D_CLASS_CN, ZONE_10, the appraised land, improvement and total values, the assessed totals (local and school), LAND_AREA, the residential and commercial year and area fields, COM_STRUCTURE_TYPE, TOT_UNITS, SALE_DATE and SALE_PRICE.
- Permits, requested: OBJECTID (paging only), PERMIT_NUM, DATE_ISSUED, CLASS, UNITS, VALUATION, FINAL_DATE, CANCEL, DATE_CO_ISSUED, SCHEDNUM and the address parts.
- Never requested, never stored, never shown: OWNER_NAME and the owner's mailing address parts, LEGAL_DESC, CONTRACTOR_NAME, BID_AUTHNAME and LOCATION (free text). A test enumerates the exact allow-list and checks that none of these names is in any request, and that a hostile response carrying them stores none of it.
- Stored: parcels of class 1220, 1225, 1250 and every class starting with 2, and only permits linked to a kept parcel and issued within `permitYears` (10). A permit is stored inside its parcel's shard. Class 0200 (commercial vacant land) is dropped to keep the store small.
- Every stored text must match a strict pattern, or it is stored as "unreadable". Text that looks like an email address or a phone number is "unreadable".

## What is stored, and its size

`place/denver/parcels/NN.json` (64 shards by a hash of the street name, permits inside), `place/denver/index/NN.json` (64 shards, schedule number to street shard) and `place/denver/state.json` (counts, total bytes, the pull id, the layers' edit dates, written last). A whole replace on every pull, each document carrying the pull id; a page uses only documents whose pull id matches the state's and otherwise says it is being refreshed. A pull or import that would store more than `maxStoredBytes` (8,000,000, **[CONFIRM]**) is refused with counts and stores nothing.

Measured on the fake pull (150 parcels, 450 permits stored): 129 documents, 109,232 bytes compact. Estimated for the real tables: a parcel row is about 217 bytes and a permit row about 85, an index entry about 24. 14,825 parcels give about 3.3 MB, the index about 0.36 MB, and at most 43,627 permits about 3.8 MB: **about 4 to 7.5 MB, under the 8 MB cap even if every permit were kept** (real text can be longer than the invented rows, so this is an estimate, **Unconfirmed until a first pull counts them**).

## Guards

- Before any data request the pull re-reads each item's information. If the item id or the SHA-256 of the 1,094-character licence text differs from `denver.json` (prefix `1f4202215cdd0c33`), it stops with "The City's terms text changed; read it again" and pulls nothing.
- Paging is keyset by OBJECTID, 2,000 rows a page, with the layer's last edit date read before and after; if it moved the pull retries once, then refuses. Rows read must match the count query; a shrink of more than `maxRowDropPercent` against the stored count is refused. A response that is not the expected shape (an error in a 200, a repeated row id, a retyped field, a body over `maxBytes`, a redirect to another host) is refused and nothing is stored.
- A second run with the same edit dates is quiet.

## The match and what the page shows

Local, on stored documents, with `src/streets.mjs` (the normaliser, a pure module) and `denverFor` in `src/denver.mjs`. "In Denver" means the deal's county is 08031; the city text is never used. A parcel number on the deal (13 digits, spaces and dashes read) wins over the street. Matches are exact or loose (a direction or street type missing on one side); several matches are listed side by side and **nothing is picked silently**: a principal picks one, which is stored as `property.parcel` (a public-record value, dated the day the tables were pulled, row id `denver:<13 digits>`). The page's load of these documents is separate from the deal's, loads nothing unless the county is 08031, and degrades with a plain line on failure.

A deletion request that blanks a deal's property name or street also blanks that deal's `property.parcel` (a parcel number keys the owner on the public roll).

Words the page shows, word for word (in `web/lib/deals-denver.mjs`): the City's "PROVIDED AS IS WITHOUT WARRANTY OF ANY KIND" and "NOT FOR ENGINEERING PURPOSES", the credit lines, the value caveat ("An assessor's value is a tax figure, not a market value ..."), the permit note, and a sentence for each case with no figure (not loaded, not in Denver, no street and no parcel, no street number, no match, several matches, no permits, being refreshed, could not be read).

## Marks: Checked, Seen, Unconfirmed

These are carried unchanged from the plan, read on 2026-12-10. Checked means read in a response or page that day. Seen means seen only in aggregate counts or a neighbouring product. Unconfirmed means inferred.

| Fact | Mark |
|---|---|
| Service host, both layers' item ids, `Query,Extract` capabilities, JSON format, no token, pagination, order-by and statistics supported | Checked |
| 240,601 parcels and 43,627 permits in the layers; `maxRecordCount` 2,000; `dataLastEditDate` 2026-12-09; permits "mapped on a daily basis" | Checked |
| The licence text of both items (1,094 characters, identical), `access: public`; the "ACCESS CONSTRAINTS: None" line is on the Dec-2024 hosted copy only | Checked |
| `https://services1.arcgis.com/robots.txt` returns 403 "Invalid URL" (no rule) | Checked |
| 14,825 parcels in the kept classes (by a count query); every kept `SCHEDNUM` is 13 characters; 10,562 kept rows with a sale price above 0 | Checked |
| Permits: `DATE_ISSUED` is the date the permit was paid, per Denver's description; only type COMMCON; 3,584 without `SCHEDNUM`; `CO_REQUIRED` is "No" in every row | Checked |
| `DATE_CO_ISSUED` is a text field; all 4,420 non-blank values are 22 characters long | Checked |
| What each class code means (the names beside each code today) | Seen |
| Whether the layer's update frequency; the metadata states none | Unconfirmed |
| Denver's open-data hub terms and Esri's terms for hosted services | Unconfirmed (unread) |
| What `_LOCAL` against `_SCH` assessed values mean; what a sale price of a non-arm's-length transfer looks like | Unconfirmed |
| Date formats and time zones of the layers; the format of `DATE_CO_ISSUED` (the parser accepts two strict patterns, anything else is "unreadable") | Unconfirmed |
| Whether address parts are filled for condominiums and multi-building parcels; whether a parcel's one year and area describe one building or all | Unconfirmed |
| Whether apartment builds sit in the residential permit layer rather than this one | Unconfirmed |
| The format of a hand download for `--from-file` | Unconfirmed |
| The storage estimate above | Unconfirmed until a first pull counts it |

The values in `denver.json` marked **[CONFIRM]** (the neutral user agent, `permitYears`, `maxStoredBytes`, the cross-check tolerances, the stale-after days) are placeholders a principal confirms.

## Who can read these documents

Only the Denver pull's own lists (`LOADS.denver`, `LOADS.denverState`) and the deals page's exact-path load (`dealDenverLoads`). No model-facing step, scoring, the triage, routes or a deletion request loads `place/`. The deal-side files import the pure `src/denver.mjs` and `src/streets.mjs`, never `src/sources/denver.mjs` (which makes requests); `test/denver-handoff.test.mjs` and `test/deals-handoff.test.mjs` scan for it.

## Commands

    outbound sources run denver [--force]       refuses until place.denver records a decision
    outbound sources run denver --spike         the same; when allowed, prints shapes only and writes nothing
    outbound sources run denver --from-file DIR import an owner-run download (not gated; named columns only)
