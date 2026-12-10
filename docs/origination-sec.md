# SEC reported loan and financial evidence (#47)

The existing SEC CMBS adapter and the existing principal-only **Opportunities** view now expose reported information alongside discovery. This is not eligibility, verified current debt status, a verified lien position, or a determination of collateral quality. Re-running the read-only projection does not request external data or change the existing bank scoring, deal grading, briefer, or outreach workflows.

## Definitions and provenance

Definitions are from [17 CFR 229.1125, Schedule AL item 2](https://www.govinfo.gov/content/pkg/CFR-2025-title17-vol3/pdf/CFR-2025-title17-vol3-sec229-1125.pdf), and the XML tag names are cross-referenced in the [CREFC IRP v8.4 Schedule AL mapping, pp. 60–62](https://www.crefc.org/common/Uploaded%20files/CREFC%20IRP%20v8.4_Final.pdf). See also the existing E4-S1 spike in prd-signal-pipeline.md. These are field definitions, not assurance of coverage or correctness of a particular filing. No real filing values were put in this repository.

| Evidence | Form ABS-EE EX-102 field | Interpretation |
|---|---|---|
| Loan report period | reportingPeriodEndDate | Date of the report, not today's verified loan status |
| Original principal | originalLoanAmount | USD at origination |
| Outstanding balance | reportPeriodEndActualBalanceAmount | Actual reported USD as of the above period, one amount for the securitized asset / loan, not each collateral property |
| Original and modified maturity | maturityDate, postModificationMaturityDate | Separate disclosed dates |
| Payment status | paymentStatusLoanCode | Reported code, decoded with existing schema table |
| Workouts | workoutStrategyCode | All disclosed strategies, not completed events |
| Special servicing | mostRecentSpecialServicerTransferDate, mostRecentMasterServicerReturnDate | Date-based reported evidence only, not independently confirmed present servicing or holder |
| Property status | property/propertyStatusCode | Reported property-status code |
| Latest statement dates | property/mostRecentFinancialsStartDate, mostRecentFinancialsEndDate | Disclosed operating statement interval; no automatic annualization, no inference of date from filing period |
| Reported NOI | property/mostRecentNetOperatingIncomeAmount | Reported USD, before debt service and capital items; issuer-reported rather than independently audited |
| NOI method | property/netOperatingIncomeNetCashFlowCode | CREFC standard, PSA definition, or underwriting calculation method; this code describes methodology, not a claim of an unadjusted cash-basis actual |
| Physical occupancy | property/mostRecentPhysicalOccupancyPercentage | Fraction between 0 and 1 as received from XML. No independently documented occupancy as-of date in the examined mapping; use unknown rather than attach the financial statement date |
| DSCR NOI | property/mostRecentDebtServiceCoverageNetOperatingIncomePercentage | Ratio, not percentage; numerator is NOI |
| DSCR NCF | property/mostRecentDebtServiceCoverageNetCashFlowpercentage | Ratio; net cash flow numerator |
| Historical underwriting NOI | property/netOperatingIncomeSecuritizationAmount | Underwritten NOI as of securitization, not latest reported statement NOI |
| Historical underwriting date/method | property/financialsSecuritizationDate, netOperatingIncomeNetCashFlowSecuritizationCode | Separate original operating statement date and calculation method |
| Projected financials | None mapped | Unknown; never substitute securitization accounting or extrapolate the latest statement |

One lead per stored loan ID; a portfolio can have multiple properties but retains one loan-level balance. We do not sum property-level NOI or derive an allocated loan balance; a filing can carry consolidated economics. Legacy snapshots disclose only their stored NOI, occupancy and unspecified-basis DSCR; the newly mapped dates/bases remain unknown until an authorized refresh. Missing/malformed values are represented as null; zero is retained. The opportunity list retains existing source URLs and retrieval date; all asset-specific evidence is restricted to principal-facing storage/view. New property-financial changes are redacted from change logs.

## Verification status and gate

No live pull, schedule activation, data purchase, deployment or contact was authorized by #47. Verification is implemented in the existing read-only `outbound sources verify edgar` path (still refuses a placeholder SEC User-Agent). The independent tag comparison checks sampled stored loan fields against the exact EX-102, and checks property fields when corresponding property blocks are present directly in the same asset record. Split portfolios are counted explicitly as requiring manual property reconciliation rather than guessing child identities. A warning identifies no kept loan in sampled trusts. The verification check emits comparison/mismatch counts, not the sample's financial details.

Before considering the live reconciliation acceptance criterion complete, a principal with authorized SEC access should:

1. Confirm the configured SEC contact and approved source run.
2. Use the existing authorized EDGAR pull and read-only verification commands. Check `edgar.financials` counts and independently review the selected EX-102 against the opportunity card. Verify field basis, dates and units, not just presence.
3. Independently review a sample of folded portfolios as well as single-property loans and nested portfolios, including current, delinquent and returned-to-master examples. Confirm the parent balance is shown once. Do not retain or publish live sample details in Git. Keep discrepancy evidence privately with source URL, dates and the approved reviewer.
4. If any mismatch remains, mark the source unresolved; do not promote fields to verified facts or change qualification. This PR is tested only with invented filings. No observed live-field coverage is asserted.

