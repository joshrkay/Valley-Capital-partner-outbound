# Maricopa multifamily: property evidence and closed-sale comps

**Scope:** one county, multifamily, exact single-parcel property identities and one reviewer-confirmed situs ZIP at a time. A ZIP is a reproducible pilot boundary, not a broker's proprietary submarket or a countywide coverage claim. This is a private, local, read-only workflow. It does not contact sellers, score institutions, amend a deal or ingest data from the internet.

## 1. From approved records to research candidates

| Record | What it contributes | What it does not establish |
|---|---|---|
| [Maricopa Assessor apartment master](https://www.mcassessor.maricopa.gov/page/data_sales/) (R122) | Exact active APN, multifamily classification and current units, after existing class and parcel-state checks | Income, quality, historical unit count, price, clear title |
| [Sales affidavit layout](https://www.mcassessor.maricopa.gov/file/data_sales/R102_Sales%20Affidavit_Layout_ST42025.pdf) (R102) | Recorded deed reference, sale month and reported consideration; only explicitly clean single-parcel records contribute property-level prices | Arm's length, complete sales coverage, condition |
| [Maricopa County Recorder](https://recorder.maricopa.gov/recording/document-search.html) | Approved offline deed-of-trust chain context linked by exact APN | Current holder, performance, remaining balance, sale intent |
| Existing identity and institutional qualification | Current exact institutional research account, if separately established with independent evidence | Outreach permission or confirmation a note can be bought |

Follow [R122 normalization and assessor import](maricopa-raw-layout.md), [R102 preflight and import](maricopa-sales-layout.md), and [recorder import](origination-maricopa-recorder.md). All three source decisions default to **off**. The [county commercial-purpose process](https://www.mcassessor.maricopa.gov/faq/data_sales/) must be checked for the actual intended use, delivered files and retention rights. Availability of metadata or ZIP downloads is not evidence of permission. Nothing was requested, purchased, downloaded into the project, or approved for live collection.

```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities property-comp-pilot
```

The inventory shows source status and date, digests, eligible parcel IDs and unit counts, available R102 deed/sale IDs and recorded chain context. No owner/borrower or recorded party is projected. Missing, disabled, stale or incoherent sources are marked; the report never tries to fill their gaps by fuzzy matching. The pilot uses up to 35 days for assessor and recorder snapshots and 90 days for the sales delivery, in addition to underlying approval, rights and basis checks. Required sample refreshes are deliberately conservative and have not been tested for county delivery cadence.

## 2. Review sales and compute the range

Prepare a private JSON file **outside both the repo and OUTBOUND_DATA_DIR**. Copy `basis` and the assessor and sales `sha256` values from the inventory; the basis binds the projected parcel and sale evidence, including normalized sale interpretation. All examples are placeholders (insert real dates/refs from approved sources). Example shape with one comp, which is intentionally too thin to price:

```json
{
  "schema": 1,
  "reviewedOn": "2026-12-11",
  "reviewedBy": "Authorized principal",
  "rightsRef": "INTERNAL-USE-REVIEW",
  "assessorSha256": "<inventory.sources.assessor.sha256>",
  "salesSha256": "<inventory.sources.sales.sha256>",
  "basis": "<inventory.basis>",
  "subject": {
    "propertyId": "parcel:04013:11111111",
    "zip": "85016",
    "locationRef": "SUBJECT-SITUS-RECORD",
    "conditionRef": "SUBJECT-CURRENT-CONDITION"
  },
  "comps": [
    {
      "saleId": "<inventory.inventory[].sales[].saleId>",
      "propertyId": "parcel:04013:11111112",
      "zip": "85016",
      "locationRef": "COMP-SITUS-RECORD",
      "propertyRef": "COMP-OPERATING-DETAILS-AT-CLOSE",
      "unitsAtSale": 40,
      "deedReviewRef": "RECORDED-DEED-AND-CLOSED-PRICE-CHECK",
      "comparisonRef": "COMP-CONDITION-AND-OPERATING-REVIEW",
      "decision": "include"
    }
  ]
}
```

An include is a principal's attestation that this is an arm's-length closed sale of the exact parcel, that site ZIP and historical units are sourced, and that condition, quality and operating profile are sufficiently comparable to the subject **as it stands**. Review references point to approved retained evidence; the software does not independently read those documents or certify comparability. Leave unreviewed sales unreviewed. Use an explicit exclusion for reviewed but unsuitable sales; never record an ask or assessor value as a sale. Do not put names, full addresses or document bodies in reference fields. Review is valid for at most 35 days and only for the same evidence basis.

```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities property-comp-pilot --file /private/input/review.json
```

- Only sourced single-parcel transactions, not the subject itself, in the same reviewed ZIP and the current plus preceding 11 calendar months. Unit counts must be 0.5×–2× subject units. Known conflicts, related-party, partial-interest and personal-property transfers cannot enter the price set. No active listing, “sold” listing label, tax assessment, pro rata allocation, or geography expansion can fill a gap.
- One included sale per comparable parcel, preferring the latest included sale month; competing eligible deeds in one parcel-month are withheld rather than letting date precision or a tie break drive the valuation. Return included/excluded IDs, reasons and supporting refs.
- With at least five distinct comparable parcels: unweighted Q1, median and Q3 of price per apartment, times current subject units, rounded to dollars. This is an **indicative as-is screening range** from the reviewed sample, not an appraisal, confidence interval, rent/cap trend, market index or note bid. No adjustments for time, condition or tenant mix. No automatic propagation into underwriting. Without enough evidence, no numeric range.
- A research account appears only for an existing, current qualified institutional route on the exact single-parcel bank loan, with no known alias conflict and no other overlapping unreleased recorded chain. A missing research account does not invalidate an otherwise usable sale sample. Public recorded chains alone cannot set the route.
- The output is private. No persistence, outreach, paid data procurement, new provider/API integration, or production configuration change. To measure real coverage, reconcile a rights-cleared pilot sample against the requested frame and count each missing/withheld reason before considering a paid data source.

## Verification

The RED checkpoint is `42e6536` (the reviewed-comp workflow did not exist). The tests use real repository importers with invented R102, assessor and recorder rows, then exercise the report and exact qualification. The CLI is tested with all real default source gates off. See `test/property-comp-pilot.test.mjs`.
