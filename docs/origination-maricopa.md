# Maricopa assessor file pilot (#48)

A principal can use a permitted assessor file to discover commercial **parcel research leads** separately from stored loan-derived opportunities. This vertical slice is **offline only and disabled by default**. No assessor API/website automation, direct raw county file parser, paid feed, automatic qualification or outreach is implemented. A real sample has not been obtained, no county access has been authorized, no real field mapping has been assumed. See [source audit](origination-source-audit.md) and [county playbook](county-playbook.md) for blockers and permitted procurement paths.

## Evidence and scope

The [Assessor's public data FAQ](https://www.mcassessor.maricopa.gov/faq/data_sales/) describes commercial/apartment data downloads and separately cautions that commercial use must comply with Arizona law. Its [APN FAQ](https://www.mcassessor.maricopa.gov/faq/) documents three-plus-two-plus-three digits and an optional split letter; [split FAQ](https://www.mcassessor.maricopa.gov/faq/splits/) describes the processing lag. The pilot uses exact county FIPS + canonical APN (retaining split letters), never a fuzzy name/address match. Source column names and class definitions must be confirmed on approved samples before converting. The source descriptions do not establish commercial-use rights.

The normalized input is **not the asserted layout of the actual assessor's export**. An authorized operator prepares the allowlisted normalized sample outside the repository only after the commercial-purpose declaration/rights and approved class crosswalk have been reviewed. This deliberately avoids inventing production CSV column names or class-code mappings. At most 10,000 rows, a pilot subset; no claim of all-county census coverage.

## Operator gate and file contract

Principal records an affirmative dated decision under `config.json place.maricopaOrigination` (same gate convention as Denver). It must cover direct custodian data, authorized commercial purpose, scope of internal storage and joins, reviewed code crosswalk, approved receipt and exact schema. Leave disabled until rights are confirmed. This gate authorizes **only this offline import**; no network source exists.

The operator passes two separate private JSON files: approved normalized rows and a receipt reviewed independently against the actual source counts and file. Keep both inputs outside the repository **and** outside OUTBOUND_DATA_DIR, including through symlinks, so only the normalized output enters the private platform snapshot. Never put either file or an actual APN in Git. For illustration only, invented sample:

```json
{
  "schema": 1,
  "countyFips": "04013",
  "rows": [
    {"apn":"111-11-111", "classCode":"TEST1", "parcelState":"active"},
    {"apn":"222-22-222", "classCode":"TEST2", "parcelState":"active", "units":8}
  ]
}
```

Receipt metadata: schema 1, FIPS 04013, `scope: "pilot-sample"`, `asOf` date YYYY-MM-DD, `expectedRows` integer from independent count, `expectedSha256` SHA-256 of approved normalized file bytes, `classMapReviewedOn` date, and `classMap` object of reviewed class code → hospitality/multifamily/retail/out-of-scope. No invented sample code is accepted by default because the gate is off. Review the count against the real permitted dataset/export before recording receipt, not by counting the imported payload after the fact. Receipt hash validates stable bytes, not completeness of the source; note limitations in the principal review.

```sh
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- opportunities import-maricopa --file /path/to/private-input/pilot.json --manifest /path/to/private-input/approved-receipt.json
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- opportunities list
```

The import returns counts only, does not fetch anything, refuses malformed files, mismatched receipt/hash, unsafe input or stale replacement, and writes one atomic normalized snapshot under place/maricopa-origination. The CLI list and principal dashboard read the same stored projection through existing private storage and a narrowly scoped unit of work; existing platform transfer workflow can move an authorized snapshot. No model-facing action loads it.

## Identity, classification, and ambiguity

Normalize formatting and case only; never strip split letters. One exact APN key, identical normalized rows collapse, conflicting duplicate records are review only, not multiple leads. If a base APN and a letter variant or multiple variants coexist, all are review only pending affirmative grouping evidence; suffix alone is not evidence of a shared asset. Split, retired or unknown state is review only. Unmapped class stays unknown, rather than accepting a file's unsupported sector claim. Multifamily uses the existing county minimum five units; missing count requires review and known smaller properties are out of scope. The map is county-specific, not Colorado codes. No names, emails, contact/borrower/owner/address or source free-text fields are stored. Unknown liens, amounts, status and lender routes are not fabricated by a property record; existing CMBS leads remain separate until verified linkage exists.

## Live reconciliation gate (still pending)

An import whose hash and counts match its receipt records `offlineVerified:true`, **`liveVerified:false`**. The principal view says *live verification pending*, pilot sample only. The imported file never opens or schedules a source, never changes grades, and does not establish a real debt route or an independently verified property classification. Before any future activation, separately approve the source terms/method, compare the authorized export's record count and sampled APN/class/state/unit facts against the custodian, document discrepancies and independent dates, re-run actual layout tests, and approve the source under the county playbook. Only a later reviewed live-source implementation can record live verification. Follow the fixed independent pilot frame in the [audit](origination-source-audit.md); no real representative sample has been frozen yet.

Tests use invented temporary files, malformed/blocked cases and a synthetic dashboard snapshot. No network or real record requests.
