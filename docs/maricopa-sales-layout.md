# Maricopa R102/ST42025 sales affidavits (offline evidence)

This adapter is a source-context tracer, not a transaction-comps model. The complete official [R102 Sales Affidavits layout](https://www.mcassessor.maricopa.gov/file/data_sales/R102_Sales%20Affidavit_Layout_ST42025.pdf) (revision 2023-04-28, two pages, reviewed Dec 10 2026) specifies 44 pipe-delimited columns, one tax-year export. The exact public metadata PDF SHA-256 is pinned in the implementation. No actual affidavit data was downloaded, requested or purchased.

| Columns (one-based) | Meaning and use |
|---|---|
| 1–5 | Parcel number, sale month MMYYYY, reported price, deed reference, deed date MMDDYYYY. Preserve exact APN, month precision and documented deed date; do not fabricate missing dates. A blank, nonpositive or malformed price is unknown. |
| 6–7, 40–41 | Deed status/type and assessor code/description. Preserve only structured codes; no assumptions about arm's-length validity. |
| 32–38 | Partial interest, percentage and description; multi-parcel indicator and number; buyer/seller relationship and description. The source count of **0 denotes one parcel**, 1 denotes two, etc. Explicitly reviewed indicator mappings are required; blank/unrecognized codes remain unknown. No percentage allocation or extrapolation. |
| 42–44 | Personal-property indicator, reported value and description. No deductions or derived real-estate value. |

All addresses, grantor/grantee, descriptive free text, finance types, down payments, and other fields are excluded from the stored projection. Duplicate identical raw rows are counted. All rows with one exact deed reference are one event, including those whose APNs are outside the eligible cohort; only eligible exact canonical property IDs are kept with the event. Different formats for a deed reference are not guessed to be aliases; the reviewer must confirm the delivered format. Conflicting duplicate versions, contradictory flags or parcel counts, conflicting price/date or codes are unresolved. An event price is deed-level reported consideration only; no repeated attribution across parcels. A separate single-property reported price is available only with one observed and explicitly reported parcel, both reported dates, nonconflicting consideration and all four relevant flags explicitly negative. Even then the arm's-length status is unverified. There is no value appraisal, time adjustment, automated comp selection, loan balance, delinquency, foreclosure or distress inference.

## Actual rights and pilot gate

The [county Data Downloads page](https://www.mcassessor.maricopa.gov/page/data_sales/) lists Sales Affidavits among free ZIP downloads; the [published secured data request fee schedule](https://www.mcassessor.maricopa.gov/page/data_sales/secured_data/) lists ST42025 as $400 commercial / $100 noncommercial. Neither statement establishes commercial permission, actual file layout/contents, or a current price quote. Obtain permission from the direct custodian for the actual intended investment/origination use, retention and normalization; review the [commercial-purpose process](https://www.mcassessor.maricopa.gov/faq/data_sales/). No request, purchase, extraction or sample retrieval is authorized by this implementation.

The separate config switch `place.maricopaSalesAffidavit` remains off. A principal must separately approve an actual direct-custodian file and review the independent receipt, layout (including encoding and header framing), indicator codes and eligible parcel sample. The R102 PDF does not publish indicator semantics; synthetic test Y/N codes are NOT accepted as defaults. The existing assessor sample must be present; only exact research-lead APNs qualify for attachment, not split/retired/unmapped parcels. No joins by names or addresses. A snapshot hash change or rights expiry withdraws the stored sale evidence.

## Operations

```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities preflight-maricopa-sales --file /private/input/sample.txt --manifest /private/input/r102-receipt.json
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities import-maricopa-sales --file /private/input/sample.txt --manifest /private/input/r102-receipt.json
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities sales-evidence
```

Raw and receipt files must be regular private files outside the repo AND OUTBOUND_DATA_DIR; up to 10,000 rows and 20 MiB. Shared receipt controls with [R117/R122](maricopa-raw-layout.md): schema 1, countyFips 04013, scope pilot-sample, product R102, asOf, taxYear, expectedRows, expectedSha256, layout (pinned PDF hash, reviewedBy, reviewedOn, reference, headerless true, encoding utf-8), rights (approvedBy, approvedOn, validThrough, reference, commercialPurpose/internalRetention/normalize true, source direct-custodian-file), independent receipt (verifiedBy, reference). Add flagReview: reviewedBy, reviewedOn, reference, maps containing partial/multi/related/personal; each map explicitly maps observed validated single-character codes to boolean true or false, with both represented. Unknown codes are not inferred. The R102 receipt has no assessor class map because exact parcel eligibility comes from the already-approved assessor snapshot.

Preflight is counts and digests only, no stored evidence. Import repeats all checks against the exact receipt and writes only a private scoped ledger `origination-sales/sales-affidavits.json`; no raw inputs, owner names or addresses are stored. The CLI sale-evidence projection and principal-only opportunities panel display sale evidence without exposing it to scoring, models, qualification, outreach or public UI. It cannot be read through broad opportunity model loads. The source status remains offline (liveVerified false), and real coverage is unmeasured.

Synthetic tests verify deed deduplication, multi-parcel price nonallocation and offset count, unknown/conflicting/partial or personal-property flags, private exact matching, revoked/expired evidence, receipt controls, no-write preflight, guarded output and explicit principal presentation. No live source or purchasing decisions are implemented.
