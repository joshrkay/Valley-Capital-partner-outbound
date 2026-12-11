# Investment-led origination: principal-only scenario comparison

Builds on the existing deal calculator, qualification, source rights, market evidence and identity modules. No model, external data request, score changes, new messages or automatic outreach. All probabilities, purchase prices, future property economics and return hurdles are user assumptions, not forecasts, quotes or recommendations. A positive modeled NPV is not a verified transaction or an indication that a lender wants to sell.

## Industry reference and implementation choices

- [ARGUS](https://www.altusgroup.com/solutions/argus-intelligence/): separate property cash flows, sensitivities and forward assumptions. Our existing calculator remains the source for the as-is value and three note-resolution cash flows.
- [Moody's CRE lending suite](https://www.moodys.com/web/en/us/solutions/lending/commercial-real-estate.html): credit metrics, stress and loan valuation. We do not claim calibrated default/loss models; scenario probabilities are hypothetical.
- [CRED iQ](https://pages.cred-iq.com/riskmodels): historical property and loan evidence. Use existing reported filing data and approved manual market benchmarks.
- [Dealpath](https://www.dealpath.com/ai/): comparable deal screening and portfolio-aware prioritization. Our principal-only comparison does not change institution scores or grant outreach permissions.
- [Newmark loan-sale advisory](https://nmrk.imgix.net/uploads/documents/Newmark-Capital-Markets-Loan-Sale-Advisory-Services.pdf): distinguish resolution paths rather than equate collateral value with the note.

## Usage

Open Deals → Investment analysis, or use a private scenario JSON file (outside the repository and OUTBOUND_DATA_DIR):
```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities investment --file /private/input/scenarios.json
```

The report is recomputed from stored deals and existing qualifications; the input and report are not persisted, emitted into jobs, sent to a model, or transmitted to any third-party data provider. CLI output is private; do not paste it into shared logs. Web access is principal-gated and reads narrowly scoped existing documents using the existing unit of work.

Illustrative, invented inputs (replace deal IDs and dates, verify values):
```json
{
  "schema": 1,
  "hurdle": 0.20,
  "assumptionsAsOf": "2026-12-11",
  "riskLimits": {
    "maxNegativeNpvProbability": 0.30,
    "maxWorstNpvLossPerCapital": 0.35,
    "maxExpectedMonths": 24
  },
  "cases": [
    {
      "id": "deal-0123456789",
      "price": 3000000,
      "acquisitionCost": 100000,
      "probabilities": {"dpo": 0.4, "modify": 0.3, "foreclose": 0.3},
      "stabilization": {
        "targetAnnualNcf": 900000,
        "exitCapRate": 0.075,
        "months": 18,
        "capitalCost": 500000,
        "monthlyCarry": 10000,
        "sellingCostRate": 0.02
      },
      "market": {
        "metric": "revpar",
        "unit": "usd-per-available-room-night",
        "marketStartId": "SELECT_APPROVED_RECORD_ID",
        "marketEndId": "SELECT_APPROVED_RECORD_ID",
        "propertyStart": {"value": 100, "start": "2024-01-01", "end": "2024-12-31", "sourceRef": "EXAMPLE-PROPERTY-REPORT-A"},
        "propertyEnd": {"value": 75, "start": "2025-01-01", "end": "2025-12-31", "sourceRef": "EXAMPLE-PROPERTY-REPORT-B"}
      }
    }
  ]
}
```

Market and stabilization sections optional; omit unavailable evidence instead of inventing it. All return, cap, selling-cost rates and probabilities are decimal fractions. Cases have a single common hurdle; duplicate deal IDs refused. Assumptions date must not be later than analysis date or older than 30 days. Optional risk limits are explicit, never defaults. Negative-NPV probability is hypothetical scenario weight, not statistical credit risk; worst NPV loss per capital is the nonnegative loss at the common hurdle divided by peak funding. If risk limits missing, ranking has no explicit downside/duration filter.

### Recorded bank loans

Start the existing underwriting record only from a current principal-qualified single-parcel recorded bank loan with independently verified identity and a bank-tape balance:
```sh
OUTBOUND_DATA_DIR=/private/data npm run outbound -- opportunities investment-start-recorded --id REVIEW_ID --by "Principal"
```
This creates the deterministic existing deal record, copies only verified loan balance and county (no borrower names or addresses); it does not fill unsourced operating figures, alter the account, or send. Repeated start is idempotent. Review and enter sourced annual NOI and size on Deals; use the same ID and `"kind":"recorded"` in the scenario. User-supplied `annualIncome: {value,start,end,sourceRef,assetRef}` must match the verified route asset reference (exact parcel reference for recorded bank loans, exact CMBS loan key for a single collateral), the bank-tape/broker deal NOI and annual period end, and is a principal-attested source reference, not an independently audited operating statement. For copied CMBS data, a full annual period and matching explicitly reported non-underwriting-method NOI are required; legacy/partial/open-period copying cannot qualify a comparison.

REO remains a separately qualified property disposition, not a note. Multi-collateral CMBS and multi-parcel recorded notes are withheld from institutional ranking until a full portfolio underwriting model exists; a deal's first collateral is not the whole portfolio.

## Calculations

- Market-relative performance: same metric, unit, geography, methodology and publisher; property and market windows match; durations comparable; positive baseline. Difference between percentage growth rates plus a hypothetical market-matched endpoint and observed gap. Supports sale price per hotel key, apartment unit or retail SF where the actual observed property and approved market series share the same metric and dates; the endpoint is not an appraisal or recovery estimate. Historical series may be descriptive when stale.
- Stabilization: target annual net cash flow / exit cap rate; separate upfront capital, monthly carrying expense and sale fees; discounted at common hurdle; compare present value to existing as-is valuation. This intentionally models no operating receipts during stabilization; no note recovery or title entitlement implied.
- Note scenario PV: reuse existing unlevered DPO, modify, foreclose flows; positive-probability missing scenarios refuse calculation; probabilities must total 1. Discount each cash flow under common hurdle; probability-weight the scenario PVs; subtract acquisition costs to get indicative price ceiling. At an assumed price, show expected and worst NPV, probability of negative NPV, conservative peak capital (costs before receipts in each month), worst nominal net and expected duration. No weighted IRR. Zero-weight outcomes are omitted; assigning zero weight is an explicit assumption.
- Relative comparison: nonprovisional current income basis, explicit acquisition costs, any total-owed claim must be current bank-tape evidence, positive modeled NPV at a common hurdle, and current existing qualified institutional route required. Recompute against current source/guard/qualification and reject known alias conflicts and duplicate loan identities. Only exact single-collateral deals; nonmatching records remain research-only. Rank by expected NPV divided by worst peak capital and then expected NPV. Group by existing account; summed peak funding and worst NPVs are conservative sums, not correlated portfolio risk models or allocations. No inference of seller intent; a human decides whether further research is justified.
- Existing underwriting defaults remain unconfirmed until principal approves them. No grade or candidate weights changed. The existing score and message guard do not consult these results.

## Verification and limitations

Synthetic end-to-end tests include current reviewed CMBS and bank scenarios, suppression, stale/partial NOI, duplicate loans, market-period mismatch, unknown data and independently calculated discounted cash flows. Source approval, calibration, actual scenario probabilities, commercial market coverage, full portfolio modeling and verified investment execution remain outside this slice.
