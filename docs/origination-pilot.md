# Property origination four-week coverage pilot (#52)

**Implementation is a measurement workflow, not a measured live result.** No assessor/recorder file, licensed vendor sample, source activation, purchase, outreach or real property review was performed as part of developing this report. The authorized independent property frame and live county rights/verification are still external gates. A default empty private data folder reports **not-run**, with no coverage percentages. Use the source register and sampling protocol in [origination-source-audit.md](origination-source-audit.md). Only use source terms and budget decisions actually approved by principals.

## Freeze the independent property/loan denominator first

Use a separate private input folder outside the repository and **outside** `OUTBOUND_DATA_DIR`, since the platform snapshot copies the latter. Inputs are regular JSON files <= 16 MiB. Never commit or log the cohort or its references. Run:

```text
outbound opportunities pilot-freeze --file /private/input/manifest.json --by "Approving Principal"
```

The input object supplies `protocol: "valley-origination-coverage-v1"`, `start` (first day of a four-week window, today or later), `frame: "authorized" | "partial" | "blocked"` and `recorder: "authorized" | "unavailable"`. The latter is the pilot-wide recorder availability gate; an unavailable recorder cannot support full county coverage. The ending date is derived (start + 27 days). The immutable manifest hash is calculated over the normalized record; no silent substitutions or changes after freeze. This version supports one frozen pilot per private data folder. Keep the original if a new cohort is later approved.

- `frameCells`: exactly one per combination of county FIPS (04013, 04021) and sector (hospitality, multifamily, retail). The six target sample counts are fixed 25/25/25 and 8/9/8 respectively. For each cell, `status: "authorized"`, `frameN`, `excludedCount`, `sourceRef`, `sourceSha256` (64 lowercase hex), `selectionEvidence` (private reference to deterministic selection), `classMappingVersion`, `approvedBy`, `approvedOn` are required; sample n is the smaller of independently counted eligible frame N and target, not a function of observed vendor data. A cell with no authorized source is `status:"unavailable"`, no frame N, and no representative property members. All six authorized means authorized frame; some means partial; none means blocked. Raw frames are not retained here; the approving principal checks the real file, class mapping, asset links and independent counts before importing the manifest.
- `members`: opaque unique `id`, `kind: "property" | "loan"`, `stratum: "R" | "E"`, `sector` (three buy-box sectors, or mixed for a distinct portfolio loan), `county` (five-digit target FIPS), `assetReference` (private canonical APN-group property reference or independent canonical recorded instrument/SEC loan reference), `eligibilityEvidence` (private evidence that establishes sector/location rather than lender distress). No canonical asset reference may appear twice for the same kind, including across strata. Representative property counts must match the frozen allocation; the separate enriched stratum has at most 30 loan and 30 property units. Independently identified loan units are a different denominator; never estimate percentage of all outstanding loans from it.
- The pure `rankSample(ids, limit, {enriched})` helper implements the fixed SHA-256 ranking of distinct canonical eligible IDs, with seeds in the source audit. Run privately on the independently established full frame in each cell; retain the private selection evidence. This importer cannot itself verify an external full frame or its original source's contents.
- Optional `member.notApplicable` array with `field`, independent `reason` and `evidence` may remove only genuinely non-applicable fields. Core parcel/debt/route/qualified-opportunity denominators cannot be reduced. Executed rent is intrinsically N/A for hospitality. Unknown is not N/A.
- Optional `budget: {annualMaxUsd,perIncrementalLeadMaxUsd,approvedBy,approvedOn}` is fixed before the pilot and required for any vendor sample comparison. It records evaluation ceilings, **not** authorization to purchase.

All data is stored privately under `origination-pilot/pilot.json`.

## Capture each week on the identical frozen cohort

```text
outbound opportunities pilot-week --file /private/input/week-1.json --by "Reviewing Principal"
```

Input fields: `week` (1–4), `source` (generic stable label, `public` for baseline), `kind: "public" | "vendor"`, `observedOn` within the specific seven-day window and not in future, `status: "available" | "blocked"`, `researchMinutes`, `costUsd`, optional `annualQuoteUsd` (vendor only), and `outcomes` array. Available sources require `rights:{approvedBy,approvedOn,internalUse:true,manual:true,reference}`; vendors also require `sampleOnly:true` and pre-approved budget. No purchases, automated acquisition, unverified export or licensing trial is triggered by this command. Blocked source has no outcomes. Each source/week is immutable; exact retry is idempotent.

Each outcome references a frozen member `id`, `field`, `status` (valid, unknown, stale, conflicted, unavailable). Unobserved applicable fields remain unknown. A **valid** outcome requires `verifiedBy`, independent private `evidence` reference and `asOf` date. No actual loan amount, financial value, borrower, address, contact or source material is copied into the report. Validate the content against the original source independently, not an inferred status.

Fields and units are tracked separately:

| Unit | Fields |
|---|---|
| Property | parcelRecord, buildingFacts, debtRecord, originalLender, currentRoute, actualNoi, executedLeaseRate, qualifiedOpportunity |
| Distinct loan | originalLender, currentHolder, verifiedServicer, originalAmount, outstandingBalance, maturity, firstLien, loanStatus, qualifiedOpportunity |

For valid sensitive fields the evidence basis must be explicit: `basis:"actual-reported"` with `periodStart`/`periodEnd` for actual NOI; `executed-lease` with canonical `unit` (`usd-per-unit-month`/ `usd-per-sf-year`) for signed lease rates; `documented-original-principal`, `documented-outstanding-balance`, `affirmative-first-lien`, `documented-performance`, or `verified-current-role` for corresponding loan/route facts. Maturity alone, original principal, reported historical lender, property condition, and aggregate market statistics never imply a different field. Staleness is assessed separately against the observed field definition and evidence date by the independent reviewer.

For independently checked institutional route assertions add `routeCheck:"correct" | "incorrect"` with verification evidence (correct implies valid; incorrect implies conflicted). The report gives independently checked assertions and correct count, not correctness over all loans. The same underlying asset/loan is not blindly re-counted due multiple roles.

A qualified **loan** outcome requires `principalAccepted:true`, `principalAcceptedBy`, `verifiedRoute:true`, `eligible:true`, `qualificationRef`, `qualifiedLoanRef` and `qualificationRubricVersion` matching the independently approved rubric. A valid **public** qualification requires the actual private same-day accepted engine review in the existing principal qualification ledger, same loan ID, reference, principal name, reported period and bounded unexpired review. This preserves historical measured acceptance, not a currently authorized route; existing current qualification re-evaluation is still required for outreach. Vendor sample qualification is explicitly separately principal-attested using its authorized review evidence reference and that same approved rubric; it does not create or qualify an engine opportunity. A positive property qualification cannot cite an unrelated or merely inferred loan. [Reviewed property-to-loan identity](origination-identity.md) supplies the required exact canonical property-to-loan crosswalk. Both public and vendor positive property qualification require the frozen exact county/APN identity, current independently reviewed relationship fingerprint and the same-day accepted bounded engine review. The report revalidates the identity and accepted review; changed/expired/conflicting evidence makes results unavailable. If no verified positive remains, property qualification coverage and yield are withheld (null, never a manufactured zero). No property-to-loan link is inferred by the pilot.

## Read the aggregate report

```text
outbound opportunities pilot-report
```

Or visit Opportunities → Four-week source coverage pilot in the private dashboard. Only aggregate source/county/sector/stratum/property-vs-loan counts are returned. No member IDs, asset references, proof documents, reviewer names or private review IDs are rendered. On dashboard the exact pilot document is read in its own principal-only unit of work, never a model-facing, scoring or outreach load list. Use the existing private platform snapshot mechanism only after authorized data transfer.

- **not-run**: no frozen cohort/evidence. No percentages.
- **incomplete**: fewer than four recorded public weeks or window still in progress.
- **degraded**: four-week window finished, but representative frame, recorder or source weeks unavailable; do not claim complete county coverage.
- **complete**: measurement window and all public weeks completed with approved frame and recorder. Does not mean all fields were observed or any purchases approved.

Counts: applicable, valid, unknown, stale, conflicted, unavailable, N/A (with intrinsic hospitality vs independently documented reason counts), evidence date range. Coverage = valid / applicable; zero applicable means null (N/A), not 0%. Property qualification is explicitly withheld until linkage is verified, even if the property denominator is nonzero. Report R and E separately, property vs loan separately, county and sector separately; no pooled prevalence estimates. The latest recorded weekly snapshot is the coverage as-of date (previous weeks not silently carried forward). All weekly research minutes and direct observed costs are retained in aggregate. A vendor comparison requires complete four-week snapshots on the identical sample and authorized vendor weeks. It reports net-new valid fields relative to public, distinct loan units with newly verified roles, incremental qualified loan units, observed sample cost per incremental qualified loan, annual quote and budget comparisons. A degraded baseline is flagged and cannot establish full market coverage. No annualized or proprietary coverage claims. The purchase flag is always false.

All sample fixtures in `test/opportunities-pilot.test.mjs` and web tests are invented, including approved-source and actual qualification-interface simulations. A real four-week pilot and licensed comparison remain blocked until the operator independently obtains lawful approved files, establishes the sample, records actual observations and approves the rubric/measurement ceilings.
