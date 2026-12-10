const amount = (n) => n == null ? 'Unknown' : new Intl.NumberFormat('en-US', { style:'currency', currency:'USD', maximumFractionDigits:2 }).format(n);
const ratio = (n) => n == null ? 'Unknown' : `${n}×`;
const percent = (n) => n == null ? 'Unknown' : new Intl.NumberFormat('en-US', { style:'percent', maximumFractionDigits:2 }).format(n);
const unknown = (v) => v ?? 'Unknown';

export function SecLoanEvidence({ row }) {
  const l = row.reportedLoan;
  return <details className="small">
    <summary>Reported SEC loan evidence</summary>
    <p className="muted">As of {unknown(l.reportedAsOf)}; not verified current status. Balance is reported for the entire loan, not each property.</p>
    <div>Original principal: {amount(l.originalPrincipalUsd)}</div>
    <div>Period-end actual balance: {amount(l.outstandingBalanceUsd)}</div>
    <div>Original maturity: {unknown(l.originalMaturity)}</div>
    <div>Post-modification maturity: {unknown(l.modifiedMaturity)}</div>
    <div>Payment status: {unknown(l.paymentStatus?.label)}</div>
    <div>Reported workout strategies: {l.workoutStrategies.map((w) => w.label).join(', ') || 'Unknown'}</div>
    <div>Special servicing: {unknown(l.specialServicing)}</div>
    <div>Transfer: {unknown(l.specialServicingSince)} · Return: {unknown(l.returnedToMasterOn)}</div>
    <p className="muted">A workout code is a reported strategy rather than a completed sale; a maturity alone is not delinquency.</p>
  </details>;
}

export function SecPropertyEvidence({ property }) {
  const r = property.reportedFinancials;
  const s = property.securitizationFinancials;
  return <details className="small">
    <summary>Reported SEC property evidence</summary>
    <div>Reported property status: {unknown(property.reportedStatus?.label)}</div>
    <div>Latest operating statement: {unknown(r.statementFrom)} – {unknown(r.statementTo)}</div>
    <div>Reported NOI (revenues less operating expenses, before capital items and debt service): {amount(r.noiUsd)}</div>
    <div>NOI methodology code: {unknown(r.noiMethod)}</div>
    <div>Physical occupancy: {percent(r.physicalOccupancyFraction)} (measurement date unknown)</div>
    <div>DSCR using NOI / debt service: {ratio(r.dscrNoi)}</div>
    <div>DSCR using net cash flow / debt service: {ratio(r.dscrNcf)}</div>
    {r.dscrUnspecifiedBasis != null && <div>Previously stored DSCR (basis unspecified): {ratio(r.dscrUnspecifiedBasis)}</div>}
    <div>Underwritten NOI at securitization: {amount(s.noiUsd)} · Statement date: {unknown(s.statementAsOf)} · Method: {unknown(s.noiMethod)}</div>
    <div>Projected financials: Unknown (not disclosed by these stored fields)</div>
    <p className="muted">Reported amounts are as filed, not annualized here or independently verified. Even for a portfolio, no values are summed across properties.</p>
  </details>;
}
