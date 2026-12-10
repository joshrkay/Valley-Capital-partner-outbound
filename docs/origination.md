# Property-first origination

This feature is a principal-only research queue, not a list of qualified deals. It uses existing stored CMBS loan records and makes no source requests.

## Discovery (issue #45)

- View Opportunities under Market in the private principal dashboard, or run
  `OUTBOUND_DATA_DIR=/path/to/private-data npm run -s outbound -- opportunities list`.
  Treat the command output as private asset-level data; do not run it as a scheduled/logged job.
- The engine's read interface projects research leads from the existing EDGAR loan file. It requires one uniquely keyed, asset-level loan with at least one collateral record in a target metro and sector. Every portfolio is counted once; only the in-scope collateral is shown, and the total number of property records in the filing is displayed separately.
- The stable opportunity ID is the stored CMBS loan key. A duplicate map alias cannot create a second lead. Repeated discovery does not persist or mutate loan data; it reflects the current stored file. If the file is absent, the queue says so rather than presenting a completed but empty pull.
- Each record exposes a reporting period, retrieval timestamp, and a narrowly validated link to the original SEC filing, when available. Missing or malformed evidence stays unknown. A reported loan is not proof of a qualifying distress status, first lien, current debt holder, or collateral fit.
- No borrower/owner/servicer commentary is copied. The data gate uses the existing authenticated principal session and read-only unit of work; no model-facing action can read this projection or its origin file. No scoring, guard, draft, or outreach behavior changes.
- The next stages extend the same private engine interface with additional evidence, explicit review controls, and independent qualification. Any review state must be stored privately, keyed by the stable opportunity identity, never in source documents or model inputs.

## Independent collateral review (issue #46)

The queue has an independent collateral-fit gate. The rubric in `origination-rubric.json` is versioned and ships **unapproved**; after reviewing the criteria a principal may record the approving principal, date, and matching version in an approved configuration change. Increment the version on any criterion change and require fresh approval. Approval is not a positive asset decision: a principal must still review location, property characteristics, market liquidity and indicative economics independently of loan status or any grade. The original acquisition score and Deal grade remain unchanged.

- In the queue, choose Review collateral, or run `outbound opportunities collateral --id <loan-key>` privately. No source request is made.
- The review reads only the existing deterministic Deal record for that loan (the stored source identity must match exactly), then separately loads the exact Census area shards for the selected single property. A multi-property loan cannot inherit one property's operating figures or area evidence. Missing, malformed or unreadable data stays unknown.
- The deal's sourced property size, year built, occupancy, NOI, RevPAR and dated valuations are shown with original source/date, not its loan figures, calculated grade or score. Estimates and reported values are not treated as equivalent. Check NOI period basis and condition before underwriting; no acquisition price is inferred.
- Census context retains geography, vintage, margins and warnings. These are ZIP/county aggregate estimates, not a specific property's rent or a commercial submarket. Local commercial transaction liquidity remains unknown until independent market evidence is added.
- The read is principal-only with existing unit-of-work storage and RLS gates; no model-facing load lists, scoring weights or outreach behavior change. The approval gate is exposed as `row.collateralFit.rubric.approved` with `row.collateralFit.status` still pending an explicit principal decision.
