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
