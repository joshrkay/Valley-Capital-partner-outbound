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
