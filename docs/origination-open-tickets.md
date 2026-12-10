# Origination follow-up tickets (open acceptance gaps)

These implementation tickets remain open after the public-source-first offline tracer bullets. No source rights, live activation, vendor purchase or outbound communication are authorized by this document. The owner can publish these as follow-up issues; they are not represented as completed stories.

## Draft ticket A — Verify property-to-loan identity before property yield can be measured

**Depends on:** #48/#51 authorized files, #47 dated SEC data, #52 frozen sample.

**Problem:** A property cohort member is an independently defined canonical parcel/building identity. An accepted loan review, an exact address match or a recording on the same parcel alone does not prove that the loan covers that sampled asset.

**Acceptance criteria:**
- Model a reviewed canonical property/parcel group to a precisely documented recorded instrument/SEC loan, preserving many-to-many portfolio relationships, source references, dates, conflict state and principal approval.
- Require authoritative loan-to-parcel evidence, not fuzzy name/address joins. Split/retired parcels, ambiguous mappings, amendments, releases, or unresolved identity remain unavailable; do not double-count loan units.
- Enforce evidence rights, freshness and source reconciliation; mismatch or changed identity withdraws the relationship.
- Pilot positive property qualification must match the frozen cohort member's exact identity, its verified loan relationship and the same accepted, bounded, dated review. Apply the same relationship standard to vendor trial observations.
- Before this ticket passes, property qualification observations must remain unknown/unavailable; property qualification coverage/yield is withheld. Keep loan-only coverage/reporting available and test unrelated valid loan review, duplicate portfolios and cross-county APNs.

## Draft ticket B — Verified bank-held debt route and separately approved REO disposition

**Depends on:** lawful authorized county files and verified identity/recorded-chain evidence (ticket A), principal definitions for REO.

**Problem:** The qualification engine deliberately supports only a verified CMBS special-servicer route using dated SEC loan evidence. The county recorder parser shows recorded instrument and beneficiary references, but explicitly leaves current holder, balance, lien and payment status unknown; these cannot safely become a bank qualification. REO is property ownership, not a loan balance.

**Acceptance criteria:**
- Require independently reviewed, dated current holder, actual outstanding balance, affirmative first-lien priority and eligible observed performance for the same verified debt instrument; original amounts/nominees/recorded beneficiary/foreclosure alone cannot establish current loan facts.
- Exactly resolve the current institution to a reviewed existing FDIC/account identity; duplicates, stale or conflicting evidence remain leads. Preserve existing guard, suppression, outreach sequence, research-pilot and claims controls; never create a duplicate account or auto-send.
- Define and separately approve an REO-specific acquisition rubric (property ownership/title, seller authority, asset-level economics and an appropriate property value/size criterion); do not fake a first-lien loan or balance on a foreclosed property. No source currently verifies the full REO route.
- Add independent source reconciliation (permitted authoritative records) and tests for dated conflicts, released loans, wrong institutions and REO without debt. No live source or purchases without separate rights/approval.

## Draft ticket C — Evidence-backed next-county rollout decision

**Depends on:** #44 source audit, #52 measured public pilot, #53 Pinal offline parser, tickets A/B where needed.

**Problem:** The current report's fixed blockers and offline-only snapshot flags intentionally cannot authorize production or make a measured cost-based county ranking. A future proof-based readiness transition is not implemented.

**Acceptance criteria:**
- Record separately approved source rights, exact lawful delivery/layout, independently verified live custodian counts and sampled field/document/holder reconciliation, checked date, verifier and source digest; expiry/invalidation on changes. Offline receipt hash/count never qualifies as live reconciliation.
- Keep the four-week representative and enriched cohorts distinct; require actual comparable measured evidence and independently allocated county/source cost, incremental distinct qualified loan count and approved marginal cost ceiling. Missing data, failures or zero incremental denominator stay unresolved rather than extrapolate combined cost.
- Require a recorded principal decision on the exact county/current proof, after all gates pass. Distinguish blocked, ready for principal decision and approved assessment; a readiness assessment still cannot activate a live source or purchase data.
- Implement supported lawful adapter/worker configuration separately, after required external rights, proof and explicit activation authorization. Retain rollback/disable path and private audit. Test blocked on each missing/stale evidence component, and a synthetic all-gates-passing readiness decision that still cannot trigger activation.

Until these tickets have both implementation and required external evidence, keep the corresponding claims limited to research leads, withheld metrics and offline readiness.

### Ticket B implementation note (offline only)

Bank and REO private qualification now have a separate recorded-evidence review, not a new source connector. Use `outbound opportunities recorded-qualification` to list hashed review IDs, then `recorded-qualification --id REVIEW_ID` to read the current review token and unresolved facts. Submit through the principal-only recorded qualification page or `outbound opportunities recorded-qualify --id REVIEW_ID --by PRINCIPAL --file PRIVATE_JSON` (file outside both the repository and OUTBOUND_DATA_DIR). Always start from the actual verified identity; the engine revalidates source fingerprints and checks each fact against the exact instrument and *all* verified property references. Input includes:

- `reviewToken` (CLI), `instrumentRef`, `propertyRefs`, independent `verifier`, `verifiedOn` (YYYY-MM-DD), `conflictFree: true`, `validThrough`, and `route.accountId`.
- `facts`: two independent matching observations for each of `holder` (FDIC key), `balance` (actual outstanding USD), `lien` (first/other), `performance` (non-performing/sub-performing/performing); or REO only `owner`, `authority` (FDIC keys), and `value` (property valuation USD). Each observation includes `value`, `sourceKind`, `sourceId`, `documentRef`, `sha256`, `verifiedBy`, `rightsApprovalRef`, `rightsApprovedBy`, `rightsApprovedOn`, `asOf`, `instrumentRef`, `propertyRefs`. These are principal attestations of independently inspected permitted documents, not an automated assertion of source access or live verification.
- `criteria`: location/property/liquidity/economics, each with `decision: "fit"` and sourceKind, sourceId, documentRef, sha256, verifiedBy, rightsApprovalRef, rightsApprovedBy, rightsApprovedOn, asOf, instrumentRef, propertyRefs. No raw documents, personal borrower details or unlicensed vendor data.
- Bank sources: current bank tape or servicing documents for holder/balance/performance; current title report or recorded chain for lien. REO sources: title report/current deed for owner; seller authority/bank document for authority; appraisal/bank document for value. Criteria use dated public records, market reports, broker documentation, appraisals or bank documents as appropriate. Rights must be approved outside this workflow; references certify the approval, not confer it.

All dated evidence is bounded to 35 days; review duration is at most 30 days and cannot outlast the underlying identity. Positive status requires an existing unique active FDIC bank account, guard/suppression checks and current facts with no evidence conflict. REO needs separate principal approval of `reo-origination-rubric.json`, including explicit property value bounds; it ships unapproved. REO reviews carry an asset identifier, not a loan ID/balance, and do not count as qualified loans. No live bank tape, title, holder, balance, ownership or seller evidence has actually been verified by this implementation.

A public bank-loan observation must reference the actual same-day accepted bank review, which is re-evaluated against current identity, documentation, account and guard state at observation intake. Positive property observations (public or vendor) also recheck identity and the current reviewed qualification when reporting; stale evidence returns to unavailable. REO disposition never contributes to qualified-loan units. Rollout proof context binds the exact applicable private review and identity/source/guard records, rule/rubric version and comparable projected pilot measurement, not just aggregate counts. Changes require a fresh decision; none authorize activation.
