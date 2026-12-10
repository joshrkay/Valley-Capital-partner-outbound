# Maricopa raw assessor file preflight (offline only)

The official custodian publishes both [Commercial Master Base R117 layout](https://www.mcassessor.maricopa.gov/file/data_sales/R117_CommercialMasterBase_Layout.pdf) (revision 2023-09-19) and [Apartment Master R122/ST42100 layout](https://mcassessor.maricopa.gov/file/data_sales/R122_ApartmentMaster_Layout_ST42100.pdf) (revision 2024-03-11). Both complete single-page PDFs were retrieved and read December 10, 2026; their SHA-256 digests are pinned in the adapter. No real data, sample ZIP, credentials or paid files were requested/downloaded.

| Product | Layout | Allowed normalized fields |
| --- | --- | --- |
| R117 / ST42082 Commercial Master Base | 20 pipe-delimited columns; county ID #1, APN #2, improvement identity #3, occupancy identifiers #4–5, floor area #13 and construction year #14 | Exact APN plus independently verified parcel class/state. Occupancy codes are not PUCs. Improvements are grouped by APN plus improvement ID; never summed as parcel floor area or confused with parcels. |
| R122 / ST42100 Apartment Master | 39 pipe-delimited columns, no header; economic unit #1, lead APN #2, PUC #4, unit counts #9–13 and total #39 | Exact APN plus independent class/state; units only when the reviewed PUC matches a multifamily class, economic unit is independently verified as exactly one active parcel, all five breakdown counts sum to the total, no competing component versions and no cross-APN economic unit ties. |

Only unambiguous parcel-level facts feed the existing assessor tracer. Commercial floor area/year are not transferred because that tracer has no verified component-level model. No complex name, address, owner, rates, values, improvement IDs or economic unit IDs are written or printed. Exact duplicate raw rows are counted; component conflicts are unresolved. Leading zeroes and APN split letters are preserved; unknown parcel state or class remains unknown. One per-parcel normalized row is produced; suffix clusters are later handled by the existing adapter.

## Rights and real delivery

The official [download page](https://www.mcassessor.maricopa.gov/page/data_sales/) lists free bulk datasets, including Commercial Master Base and Apartment Master, but the [FAQ](https://www.mcassessor.maricopa.gov/faq/data_sales/) explains the separate commercial-use obligation and formal request process. The published [fee schedule](https://www.mcassessor.maricopa.gov/page/data_sales/secured_data/) lists $350 apiece for commercial requests for ST42082 and ST42100 ($100 noncommercial); it is a listed request fee, not a quote or proof that a free download is commercially cleared. The [commercial-purpose request form](https://www.mcassessor.maricopa.gov/file/data_sales/Commercial-Purpose-Public-Record-Request.pdf) is distinct. Do not infer a free file's bytes/layout, ZIP contents, authorization, or annual cost from these metadata pages.

Before any real import: obtain direct custodian authorization for the actual investment/origination commercial purpose and retention/normalization, exact approved product/vintage and sample scope, independent raw receipt/hash/count, inspect delivered layout (including encoding, header and county ID), independent parcel class/state mapping and exact economic unit linkage. Existing source config remains disabled. The implementation accepts only a reviewed UTF-8 headerless pipe file up to 10,000 rows and 20 MiB; unknown formats fail closed. R117's headerless delivery must be separately attested (not specified in its PDF). A full-county export is not a pilot and must not be mislabeled or silently truncated.

## Usage

The normalized file is created exclusively in a private path outside repository **and** OUTBOUND_DATA_DIR. The preflight will not overwrite an existing file, import a snapshot, contact a source, activate or create opportunities. No approved real sample exists.

```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities normalize-maricopa-raw \
  --file /private/input/approved-sample.txt \
  --manifest /private/input/raw-receipt.json \
  --out /private/input/normalized-pilot.json
```

The reviewed JSON receipt contains:

- schema 1, countyFips `04013`, scope `pilot-sample`, product `R117` or `R122`, asOf calendar date, taxYear actual single tax year, expectedRows, expectedSha256.
- layout: sha256 of official pinned PDF, reviewedBy, reviewedOn, reference, headerless true, encoding `utf-8`; R117 countyId exact reviewed two-digit value (not an inferred Arizona FIPS code).
- rights: approvedBy, approvedOn, validThrough, reference to direct custodian permission, commercialPurpose/internalRetention/normalize true, source `direct-custodian-file`.
- receipt: verifiedBy (independent of rights approver), reference to original independently reviewed raw hash/count.
- classMap (exact independently documented class codes to hospitality/multifamily/retail/out-of-scope), classMapReviewedOn.
- apnEvidence: list of exact canonical APN, classCode, parcelState (active/split/retired/unknown), reference, reviewedBy, reviewedOn; R122 additionally economicUnit and singleParcelEconomicUnit boolean. Empty list means no independently verified class or state, not automatic acceptance.

Private normalized file contains provenance digests for raw bytes, raw receipt, layout and row counts. The normal CLI prints only hashes, product/year and counts; it reports offlineVerified true, liveVerified false, imported false. Review that output and the normalized file separately. **A new independently reviewed normalized receipt** must bind its exact output SHA-256 and normalized row count, county, as-of date, class map and review date; only then use existing `import-maricopa` command with that separate receipt. The adapter does not generate or claim independent approval of its own output. The normalized snapshot hash identifies normalized bytes (not raw deliverable), and its count identifies normalized parcel rows (not raw component count); this cannot satisfy live rollout proof for raw custodian rows without separate reconciliation. Do not treat either pilot as live acceptance or county coverage.

Synthetic contract tests verify duplicate/conflicting component behavior, cross-parcel economic unit ambiguity, inconsistent counts, source gating, privacy, exact hash/count/layout, exclusive output and downstream normalized receipt. All real source access, sample validation and commercial-use decisions remain pending.
