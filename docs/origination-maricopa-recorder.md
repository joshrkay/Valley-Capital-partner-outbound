# Maricopa recorded debt pilot (#51)

**Offline only, default off.** The principal can link a separately authorized normalized recorder receipt to the approved Maricopa assessor pilot in [#48](origination-maricopa.md). No raw public-record search, network adapter, paid account, OCR, actual record collection, data purchase, source activation, qualification, scoring or outreach is implemented or authorized. See [source audit](origination-source-audit.md) for the county's [sanctioned account route](https://recorder.maricopa.gov/recording/account-information.html), commercial-purpose requirements, and unresolved actual file layouts.

## Operator contract

Principal must separately record a valid dated decision under `config.json place.maricopaRecordedDebt` covering direct-custodian rights, authorized commercial use and approved file/layout, before any file read. This is not the assessor permission or an authorization for automated access. For the real pilot counsel and the principal must verify record fields directly from permitted recorder images or metadata, document independent references and reconciliation, and authorize the normalized file and receipt. Do not infer party roles from an unlabeled name index. Data files, receipts, record identifiers, and document images remain outside the repository.

Input is a **specified normalized interchange**, not a claim about the county's actual raw format. Use the existing county-loan vocabulary (documentNumber, documentType, dates.recorded, parties, property.apn, deedOfTrust.documentNumber, amounts) and the reviewed actual recorder schema. One row per recorded document. For illustration only (invented fixture):

```json
{
  "schema": 1,
  "countyFips": "04013",
  "documents": [
    {
      "documentNumber": "TEST-1",
      "documentType": "deed_of_trust",
      "dates": {"recorded": "2021-01-01"},
      "property": {"apn": "111-11-111"},
      "parties": [
        {"role": "lender", "name": "Invented First Bank"},
        {"role": "beneficiary", "name": "Invented First Bank"}
      ],
      "amounts": {"originalPrincipal": {"value": 3000000, "basis": "document"}}
    },
    {
      "documentNumber": "TEST-2",
      "documentType": "assignment",
      "dates": {"recorded": "2023-01-01"},
      "deedOfTrust": {"documentNumber": "TEST-1"},
      "parties": [
        {"role": "assignor", "name": "Invented First Bank"},
        {"role": "assignee", "name": "Invented Second Bank"}
      ]
    }
  ]
}
```

A deed with multiple explicitly covered APNs provides `property.apns` (array of canonicalizable APNs); this remains one chain, not several loans. Other documents may omit APN only if they provide an exact original deed recording reference. Releases use explicit `releaseScope: "full"` or `"partial"` only if stated and verified in that record; otherwise scope unknown. Other recorded lifecycle events use existing county types; `modification` and `cancellation` are accepted here only as recorded evidence, not new watcher types.

Receipt: schema 1, countyFips 04013, asOf (not before the assessor snapshot date), scope "pilot-sample", expectedRows from independent permitted source inventory, expectedSha256 of approved normalized file bytes, and assessorSha256 from the chosen assessor file. The importer independently checks the receipt and binds the normalized assessor frame too; if either changes, old routes are withheld until a new reconciliation. Max 10,000 documents, not a county-universe coverage claim. Raw data and receipt must be outside the repository and OUTBOUND_DATA_DIR; a platform transfer copies the latter. Keep raw recording images, names and input files in the separately approved private evidence store.

```sh
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- opportunities import-maricopa-debt --file /path/to/private-input/recordings.json --manifest /path/to/private-input/recordings-receipt.json
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- opportunities list
```

The import returns counts only and stores an atomic private projection. It reuses the existing county recording-number key and exact FDIC institution matcher, not a fuzzy name/address route. CLI listing and principal dashboard read the same stored evidence, under the existing private storage/UOW controls. No model-facing action can load the exact recorder snapshot or its raw records.

## Interpretation

- Only a root deed with an exact canonical APN in the imported assessor sample anchors a chain. A notice on the same parcel but missing its exact deed reference is unlinked, never merged by APN alone. No guessed instruments; exact duplicates collapse, conflicting same-number documents are visible as conflict, and no route is asserted. A child event contradicting the root APNs or date order stops route evidence. Same-day event ordering is unresolved unless later evidence establishes it; no guess based on sort order.
- Original lender is the institution matched to the **explicitly named lender role** on the deed. Recorded beneficiary is separately matched to the **beneficiary role** on the deed or the explicitly assigned institution when each exact assignor/assignee link is continuous. Each claim carries the source document number and recorded date. No association is a verified current loanholder, balance or lien position. If the scope, parcel, role or assignment is uncertain, no recorded-route candidate is displayed; no trustee, nominee, servicer or attorney is promoted to debt holder. MERS as nominee is not an independently verified beneficiary even if the named lender appears in FDIC data.
- Existing lender matching (including approved aliases, no fuzzy merges or person matching) only contributes an FDIC key present in the stored institutions. Raw party names, address, owner/borrower, personal or source free text are never stored in this projection; distinct trustee/servicer capacities are retained as role presence only. Unmatched names remain unresolved. Principal uses the source document reference to review, not a name inferred from the receipt.
- A full expressly scoped release or trustee's deed is a terminal recorded event if unconflicted; later inconsistent records or cancellation/partial release are review-only. Notice of default/sale is dated legal evidence, not a statement that the loan remains delinquent today. Original principal from the deed is distinct from a later expressly dated, documented historic unpaid balance; modification does not replace origination amount; the current balance, first lien, current debt holder, and current payment status all remain unknown. Portfolio chains preserve one instrument identity and do not duplicate principal across APNs.
- Offline hash/count equality does not independently establish completeness or source accuracy. `liveVerified:false` remains in the snapshot. Prior to any live source implementation or activation, obtain formal rights under the separate recorder agreement, inspect actual file schema, independently verify a permitted sample of APNs, deed references, roles and key amounts against documents/current recording history, reconcile complete counts and dates, resolve conflicts, and pass the source-specific verification gates in the [audit](origination-source-audit.md). Nothing here claims those gates have passed.

Tests use synthetic temporary files and synthetic principal dashboard records only. They verify assignment continuity, full versus partial release, contradictory references, same-day and duplicate conflicts, old-frame withhold, nominee capacity, one-chain multiple parcels, and no fabricated fields or personal names.
