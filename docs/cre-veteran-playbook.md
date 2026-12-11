# 10-Year CRE Veteran Playbook: Ownership-First Sourcing & LinkedIn Outreach

This guide documents two tightly linked capabilities built into the repo:

1. **Ownership-First Sourcing ("Who Owns What" before Analysis):** Resolving all three ownership layers (*Collateral Title*, *Current Debt Holder & Capital Stack*, and *Decision-Maker Seat*) in Track 1 (`src/sourcing.mjs`) before Track 2 (`src/analysis.mjs`) runs underwriting.
2. **10-Year CRE Veteran Outreach & LinkedIn Workbench (`cre-knowledge.json`, `src/cre-veteran.mjs`):** Talking peer-to-peer with commercial brokers, loan officers, special assets officers, CMBS special servicers, loan-sale advisors, and creditors' rights counsel — strictly **human-sent** with zero LinkedIn automation.

---

## 1. Sourcing Must Answer "Who Owns What" First

In distressed CRE debt, confusing the property owner, the recorded original lender, and the current holder/decision-maker breaks both outreach and underwriting. Track 1 Sourcing resolves three separate layers via `outbound sourcing ownership --file PATH`:

1. **Layer 1 — Collateral / Title Owner:** Usually a single-purpose LLC (SPE) controlled by a sponsor — or the lender itself if foreclosure already completed (**OREO / REO**). Never contact the borrower or property staff on a lender-sourced deal.
2. **Layer 2 — Current Note Holder & Capital Stack:** A recorded Deed of Trust alone **never proves** today's current holder. Track 1 distinguishes:
   - `bank_whole_loan` — Single bank (check FDIC merger/failure history + assignment chain + payoff letter).
   - `sba_504_first_lien` — ~50% Bank 1st lien + ~40% CDC/SBA 2nd lien (FOIA gives original amount only; verify current UPB & intercreditor/notice terms).
   - `cmbs_trust` — Securitized REMIC trust (Master Servicer + Special Servicer + B-Piece Controlling Class; check EDGAR 10-D / ABS-EE).
   - `debt_fund_bridge_clo` — Floating-rate bridge/CLO lender (warehouse/repo line pressure & expiring rate caps).
   - `fdic_receivership` — Failed bank sold through FDIC's retained loan-sale advisor.
   - `oreo_fee_simple` — Foreclosure already completed: **this is a real-estate purchase, NOT a loan purchase** (no loan balance cap, no foreclosure delay).
3. **Layer 3 — Decision-Maker & Route:** Maps the verified holder to the exact human seats (e.g., bank `<$10B` → Special Assets Head / CCO directly; front-office Loan Officer → routing/referral only; larger bank → Loan-Sale Advisor buyer list; CMBS → Special Servicer disposition desk).

### How Track 2 Analysis Uses This
When Track 1 hands off a Sourcing Packet containing `ownership`:
- If `ownership` is missing or `verificationStatus !== "verified_current"`, Track 2 raises an **`unverified_holder_chain`** warning and marks the run provisional.
- If `capitalStructure === "oreo_fee_simple"`, Track 2 automatically switches from loan-workout exits (DPO / Modify / Foreclose) to a **Direct OREO/REO Purchase** model with no loan balance cap and no foreclosure delay.

---

## 2. Human-Sent LinkedIn & CRE Veteran Outreach Commands

**Strict rule:** Never run bots, scrapers, or automated DM tools on LinkedIn. Principals use their real profile, review every draft, and send manually after checking the suppression list.

```bash
# Understand how a 10-year veteran talks to each seat
npm run outbound -- veteran seat --seat broker
npm run outbound -- veteran seat --seat loan_officer
npm run outbound -- veteran seat --seat special_assets
npm run outbound -- veteran seat --seat servicer
npm run outbound -- veteran seat --seat advisor
npm run outbound -- veteran seat --seat counsel

# Draft a LinkedIn connection note (<=300 chars), post-accept DM, or follow-up (auto-linted)
npm run outbound -- veteran linkedin --seat broker --metro Phoenix --sector hospitality --stage connect --name "Alex"
npm run outbound -- veteran linkedin --seat loan_officer --metro Austin --sector multifamily --stage dm --name "Jordan"
npm run outbound -- veteran linkedin --seat special_assets --metro Denver --sector retail --stage dm --name "Taylor"

# Run the "Tourist Detector" voice linter on any custom message you write
npm run outbound -- veteran lint --seat special_assets --text "We buy distressed loans for cents on the dollar ahead of quarter-end!"

# Pull 10-year veteran replies to real broker/banker test questions
npm run outbound -- veteran objection
npm run outbound -- veteran objection --topic upb
npm run outbound -- veteran objection --topic fee

# Build a credible principal LinkedIn profile & aggregate-data content plan before messaging
npm run outbound -- veteran profile --principal "Josh"
```
