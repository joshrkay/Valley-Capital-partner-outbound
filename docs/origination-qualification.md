# Principal qualification and existing account route (#49)

This is a principal-only decision record, not a score or deal grade, not confirmation that a loan is currently purchasable, and not message approval or sending. The collateral rubric ships **unapproved** (see origination-rubric.json and #46). Until an approved rubric and a completed documented review exist, a row stays a research lead.

## The review

In Opportunities, review the collateral evidence using the existing panel, then choose Review qualification / existing route. The separate review page can save unresolved findings, or identify a qualified CMBS opportunity and open its one existing institutional account. It never creates/promotes accounts; nothing is written to an account, source loan, Deal, score, outreach ledger or draft. Principal identity is taken from the authenticated session. The CLI uses its existing private-folder principal convention.

Every positive criterion requires a source kind, **opaque private document reference** and observed as-of date. Keep supporting documents in an authorized private document store; enter their ID only, not documents, free-text explanations, names, addresses, or contact details. The reviewer must independently inspect the evidence and attest the documented fact. The engine validates evidence type, date, known source identity and conflict rules; it does not claim to inspect a referenced internal document or independently determine its truth.

A decision requires all of the following:
- Current approved rubric, four positive independent collateral assessments (location, property, liquidity, economics) each with documentary evidence. Census context alone is not commercial liquidity evidence. All portfolio collateral must be in scope; a mixed/ambiguous sector or partial scope remains unresolved.
- Valid, dated stored EX-102 source and confirmed review of the reported outstanding balance (not original amount), $1M–$25M per current buy box, and observed eligible payment status (30–89 days or 90+ days/nonperforming matured balloon). A maturity, servicing transfer or workout code alone is not delinquency. A CMBS property marked REO stays a research lead until separate property disposition review; this path does not treat it as an outstanding mortgage eligible for purchase by mistake.
- Current first-lien priority supported by a reviewed title report, current recorded chain, current loan tape or SEC document which explicitly states the current fact, with evidence date no earlier than the stored loan's reporting period. Originated first lien, recorded mortgage alone, principal estimates and the ordinary ABS-EE securitization field do not establish current priority.
- Current asset-specific special-servicing authority, supported by dated servicing document, current SEC document or loan tape. The existing SEC loan must report transfer to special servicing without a subsequent return, and the reviewed servicer name must match exactly one existing servicer account (name or recorded alias). A trust-level reference alone is not enough; the principal confirms authority for this exact underlying loan. A different/ambiguous account or an original lender is not a verified route. The initial CMBS qualification path does not invent bank or portfolio-note identities. Unlinked Maricopa assessor leads remain research leads; eventual verified recorded debt can add more paths without delaying current verified SEC cases.
- A nonexpired principal-selected validity-through date, with no conflicting newer documented loan facts from the exactly linked Deal. Re-review is required if the stored report facts, approval/rubric, linked deal, buy box or selected institution identity change. A stale form cannot overwrite a newer review.
- Existing suppression, kill switch, sequence stops, opt-out, bounce and active-contact constraints are evaluated by the existing guard. A stopped route is not qualified or linked. Normal research pilot, contact/claims/approval rules are still applied by the existing account workflow when the principal uses it. Merely seeing the link never bypasses them. Multiple property opportunities can reference one institutional account; the tool never creates a second contact sequence.

## CLI

Read a private review using the `reviewId` returned from `outbound opportunities list`:

```text
outbound opportunities qualification --id deal-0123456789
outbound opportunities qualify --id deal-0123456789 --file /path/to/private-review.json --by "Principal Name"
```

The JSON file holds the returned current `reviewToken` (recommended; the browser checks it, and the CLI checks it when supplied), `criteria` (location/property/liquidity/economics), `loanReviewed` boolean, `lien`, `route`, and `validThrough`. The read returns allowed source kinds and currently matched institutions. An invented example of one criterion is `{"decision":"fit","sourceKind":"market_report","documentRef":"DOC-003","asOf":"2026-12-06"}` for liquidity. Use `lien.position` = first, and `route.accountId` = existing account ID with `route.role` = special-servicer, each also with sourceKind/documentRef/asOf. Invalid or missing fields stay unknown rather than positive. Private input/read output must not enter Git or job logs.

Reviews are recorded as revisions under OUTBOUND_DATA_DIR/opportunities/reviews/<reviewId>.json (or the existing principal-RLS private document store). Every review has reviewer, review time, evidence, basis hash and decision; the qualification page rechecks the latest decision, current sources, expiry and guard state rather than trusting a prior qualified flag. The main queue reevaluates saved reviews against one private snapshot. The audit emits only opaque review ID, status and unresolved count. Model-facing load lists, score and triage do not read this folder. The existing deal read helper is used without writing to deals; the existing handoff checker covers the new files and dependency closure.

No new deployment, source activation, cost or external-document lookup is authorized or exercised. Tests use synthetic source records and evidence references only. Reversible activation: until the rubric is approved, qualification remains impossible; no existing score, sources or send workflow are changed.
