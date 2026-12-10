// Published SEC ABS XML technical specification v3.1 CMBS field code labels.
// Pure shared dictionary: principal views can decode codes without importing the network adapter.
export const CODES = Object.freeze({
  propertyType: { CH: 'Cooperative housing', HC: 'Health care', IN: 'Industrial', LO: 'Lodging', MF: 'Multifamily', MH: 'Mobile home park', MU: 'Mixed use', OF: 'Office', RT: 'Retail', SE: 'Securities (defeased)', SS: 'Self storage', WH: 'Warehouse', ZZ: 'Missing information', 98: 'Other' },
  paymentStatus: { 0: 'Current', A: 'In grace period or not yet due', B: 'Late, under 30 days', 1: '30 to 59 days delinquent', 2: '60 to 89 days delinquent', 3: '90 or more days delinquent', 4: 'Performing matured balloon', 5: 'Non-performing matured balloon' },
  workout: { 1: 'Modification', 2: 'Foreclosure', 3: 'Bankruptcy', 4: 'Extension', 5: 'Note sale', 6: 'Discounted payoff', 7: 'REO', 8: 'Resolved', 9: 'Pending return to master servicer', 10: 'Deed in lieu of foreclosure', 11: 'Full payoff', 12: 'Reps and warranties', 13: 'To be determined', 98: 'Other' },
  propertyStatus: { 1: 'In foreclosure', 2: 'REO', 3: 'Defeased', 4: 'Partial release', 5: 'Substituted', 6: 'Same as at securitization' },
  modification: { 1: 'Maturity date extension', 2: 'Amortization change', 3: 'Principal write-off', 5: 'Temporary rate reduction', 6: 'Capitalization of interest', 7: 'Capitalization of taxes', 8: 'Combination', 10: 'Forbearance', 98: 'Other' },
  // Item 2(i)(1), liquidationPrepaymentCode: unscheduled payments or liquidation proceeds received during the reporting period.
  liquidationPrepayment: { 1: 'Partial liquidation (curtailment)', 2: 'Payoff prior to maturity', 3: 'Disposition/liquidation', 4: 'Repurchase/substitution', 5: 'Full payoff at maturity', 6: 'DPO', 7: 'Liquidated before 7/1/2006', 8: 'Payoff with penalty', 9: 'Payoff with yield maintenance', 10: 'Curtailment with penalty', 11: 'Curtailment with yield maintenance' },
});
