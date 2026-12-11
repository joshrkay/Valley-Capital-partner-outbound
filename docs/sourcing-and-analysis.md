# Sourcing and Analysis: Two Separate Tracks

Underwriting distressed commercial real estate debt splits cleanly into **two separate domains** with **Sourcing** prioritized first:

1. **Track 1 — Sourcing (`sourcing-catalog.json`, `src/sourcing.mjs`):** Finding distressed loan holders, verifiable public property/market records, seller data-room files, and closing data blind spots across the six target metros (Austin, Denver, Los Angeles, Phoenix, Las Vegas, San Diego) and three sectors (hospitality, multifamily, retail).
2. **Track 2 — Analysis (`analysis-playbooks.json`, `src/analysis.mjs`):** Evaluating a validated, source-cited asset packet with deterministic financial math, asset-class credit kill-switches, stress tests, and code-verified credit memo agent contracts.

## Why they are separated

- **Sourcing is the bottleneck.** No underwriting agent can salvage missing, stale, or unverified loan/property data (for example, Texas SB 1086 prohibits public property-level hotel receipts, and most county foreclosure portals sit behind anti-bot challenges or commercial-purpose rules).
- **Hard handoff boundary.** Track 1 emits an explicit **Sourcing Handoff Packet** (`schemaVersion: "1.0"`, `track: "sourcing_handoff"`) where every fact carries `{ value, source, asOf, evidenceRef }`. Track 2 refuses any packet with unsourced or malformed facts before running a single calculation.
- **Outreach firewall preserved.** Neither track touches outreach accounts, drafts, or sending, and outreach agents remain strictly blind to asset-level underwriting data.

## Track 1 — Sourcing commands

No `OUTBOUND_DATA_DIR` is needed for catalog, coverage, gap, or planning commands (`audit` reads `OUTBOUND_DATA_DIR` read-only and outputs counts only):

```bash
# Inspect every verified/known source across all 5 sourcing layers
npm run outbound -- sourcing catalog
npm run outbound -- sourcing catalog --sector hospitality --metro Austin
npm run outbound -- sourcing catalog --access built_switched_off

# See automated vs. manual vs. blocked coverage across metros x sectors x data domains
npm run outbound -- sourcing coverage
npm run outbound -- sourcing coverage --metro Phoenix --sector hospitality

# Prioritized roadmap to close the highest-leverage sourcing gaps first
npm run outbound -- sourcing gaps

# Generate an asset-specific Sourcing Action Plan (adapters + public records + seller data-room checklist + paid escalation)
npm run outbound -- sourcing plan --sector hospitality --metro Austin --county Travis --holder bank

# Audit which sourced datasets exist on disk in OUTBOUND_DATA_DIR (counts only, no prospect names)
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- sourcing audit

# 60-Second Back-of-the-Envelope Basis Triage + Timing Check (fast screen before spending diligence time)
npm run outbound -- sourcing screen --sector hospitality --metro Phoenix --balance 9500000 --size 105 --noi 720000 --capex 1800000 --maturity 2027-02-15

# Sourcer's Morning Desk: daily queue combining signals, Who Owns What, 60-sec basis triage, timing & warm shadow routes
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- sourcing desk
npm run outbound -- sourcing desk --leads /private/path/leads.json --shadow /private/path/shadow.json

# Shadow-Network Extractor: rank Creditors' Rights Attorneys, Receivers, Active Brokers, Advisors & Special Servicers
OUTBOUND_DATA_DIR=/path/to/private-data npm run outbound -- sourcing shadow
npm run outbound -- sourcing shadow --file /private/path/shadow-records.json --kind counsel

# Resolve Who Owns What (Title + Current Debt Stack + Decision Seats)
npm run outbound -- sourcing ownership --file /private/path/ownership.json

# Validate a Sourcing -> Analysis handoff packet (kept outside git)
npm run outbound -- sourcing validate-packet --file /private/path/packet.json
```

### The five sourcing layers (in execution order)
1. **Lender & Distress Signals (`lender_signal`):** FDIC Call Reports/SOD/failures/M&A, SEC EDGAR CMBS trusts, SEC bank 8-K/10-K filings, Fed/OCC/FDIC enforcement orders, Fed H.2 merger apps, FDIC loan-sale announcements, SBA 504 hotel holdings, county foreclosure notices.
2. **Property, Parcel & Permit Records (`property_record`):** Denver parcels & commercial permits, Austin issued permits, Maricopa offline assessor/recorder pilot, HUD insured multifamily mortgages/inspections/Section 8, LA County roll (pending terms), FEMA bulk NFHL & EPA ECHO bulk files.
3. **Submarket & Area Benchmarks (`submarket_benchmark`):** Census ACS & CBP, Census BPS residential permits, quarterly broker PDFs (Cushman, CBRE, Northmarq, Matthews), tourism-board hotel reports (LVCVA, San Diego Tourism, Visit Denver).
4. **Seller Data Room & Loan File (`seller_dataroom`):** Zero-cost authoritative truth requested directly from the seller (payoff ledger, note/modifications, title/tax check, T-12, rent roll, STR report, franchise/PIP, major leases/co-tenancy, appraisal, Phase I ESA).
5. **Paid Vendors (`paid_vendor`):** Escalation only when free public data + seller data room leave a material gap (e.g., one-off STR hotel trend report on a live bid; Yardi Matrix / CoStar only after pilot yield justifies license cost).

## Track 2 — Analysis commands

```bash
# Inspect sector-specific underwriting playbooks, value drivers, kill-switches & diligence questions
npm run outbound -- analysis playbooks
npm run outbound -- analysis playbooks --sector retail

# Inspect the two-track Sourcing vs. Analysis agent architecture & verification contracts
npm run outbound -- analysis agents

# Run deterministic readiness, valuation, position, 3-exit bids & stress matrix on a validated packet
npm run outbound -- analysis evaluate --file /private/path/packet.json
```

### Handoff Packet format (`schemaVersion: "1.0"`)

Keep all real asset packets **outside this git repository** (never commit prospect or property data):

```json
{
  "schemaVersion": "1.0",
  "track": "sourcing_handoff",
  "assetId": "sample-hotel-001",
  "sector": "hospitality",
  "metro": "12420",
  "holderKind": "bank",
  "sourcingSignoff": { "by": "Principal Name", "on": "2026-12-10" },
  "facts": {
    "loan_balance": { "value": 9000000, "source": "bank_tape", "asOf": "2026-12-01", "evidenceRef": "tape.xlsx#row14" },
    "total_owed_payoff": { "value": 9650000, "source": "bank_tape", "asOf": "2026-12-01", "evidenceRef": "payoff.pdf#p1" },
    "loan_rate": { "value": 0.0675, "source": "bank_tape", "asOf": "2026-12-01", "evidenceRef": "note.pdf#p2" },
    "lien_position": { "value": "first", "source": "public_record", "asOf": "2026-12-01", "evidenceRef": "title-commitment.pdf#schedB" },
    "property_size": { "value": 110, "source": "public_record", "asOf": "2026-12-01", "evidenceRef": "appraisal.pdf#p4" },
    "noi_t12": { "value": 1150000, "source": "bank_tape", "asOf": "2026-11-30", "evidenceRef": "t12.xlsx#summary" },
    "occupancy": { "value": 0.68, "source": "bank_tape", "asOf": "2026-11-30", "evidenceRef": "str-report.pdf#p1" }
  }
}
```
