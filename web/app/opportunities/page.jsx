import { requirePrincipal } from '../../lib/session.mjs';
import { qualificationRowPresentation } from '../../lib/opportunity-qualification.mjs';
import { opportunitiesData } from '../../lib/opportunities-pages.mjs';
import MaricopaSalesSection from './maricopa-sales-section.jsx';
import MaricopaSection from './maricopa-section.jsx';
import RecordedDebtSection from './recorded-debt-section.jsx';
import CollateralReviewPanel from './collateral-review.jsx';
import { SecLoanEvidence, SecPropertyEvidence } from './sec-evidence.jsx';
import { ContextOnlyBanner, NotAuthorized, PageHead, Problem, Note } from '../ui.jsx';

export const metadata = { title: 'Opportunities · Valley Capital outbound' };

export default async function Opportunities({searchParams}) {
  const result = await opportunitiesData(await requirePrincipal(), (await searchParams)?.review, true);
  if (result.kind === 'denied') return <NotAuthorized email={result.email} />;
  if (result.kind !== 'ok') return <><ContextOnlyBanner /><Problem text={result.text} /></>;
  const { sourcePresent, rows, assessor, review, recordedDebt, pinalAssessor, pinalRecordedDebt, qualificationStatuses,salesEvidence } = result.d;
  return <>
    <ContextOnlyBanner />
    <PageHead icon="dollar" tone="t-sale" eyebrow="Market" title="Opportunities"
      lede="Research leads from the existing stored commercial mortgage-backed securities (CMBS) filings, grouped by loan. Qualified opportunities require a separate reviewed decision; nothing here authorizes outreach." />
    <div className="page">
      <p><a className="btn" href="/opportunities/pilot-report">Four-week source coverage pilot</a> <a className="btn" href="/opportunities/rollout">County rollout readiness</a></p>
      <Note tone="info" role="note">A filing establishes reported information as of its stated period. Collateral fit, loan status, first-lien priority and the current institutional route require separate evidence and principal review. No external data is requested here.</Note>
      {review ? <CollateralReviewPanel review={review}/> : null}
      {!sourcePresent ? <p className="muted">No stored CMBS loans yet.</p> :
        !rows.length ? <p className="muted">No matching research leads in the stored CMBS loans.</p> :
        <section className="sec" aria-labelledby="h-opportunities">
          <h2 id="h-opportunities">CMBS collateral queue ({rows.length})</h2>
          <div className="scroll">
            <table className="plain loans"><thead><tr><th>Collateral</th><th>Status</th><th>Source</th><th>Unresolved</th></tr></thead>
              <tbody>{rows.map((row) => {const presentation=qualificationRowPresentation(row,qualificationStatuses?.[row.reviewId]); return <tr key={row.id}>
                <td data-label="Collateral">
                  {row.properties.map((p, index) => <div key={index}>
                    <strong>{p.name ?? 'Property name unknown'}</strong>
                    <div className="small muted">{[p.sector, p.city, p.state].filter(Boolean).join(' · ')} · {p.metroLabel}</div>
                    <SecPropertyEvidence property={p} />
                  </div>)}
                  <div className="small muted">{row.collateralCount} property record(s) in filing; {row.properties.length} in scope.</div>
                </td>
                <td data-label="Status">{presentation.statusLabel}<br/><span className="small muted">{presentation.qualificationNote}</span>
                  {row.reviewId ? <div><a href={`/opportunities?review=${row.reviewId}`}>Review collateral</a>
                    <div><a href={`/opportunities/qualify/${row.reviewId}`}>Review qualification / existing route</a></div>
                    <div className="small muted">{presentation.rubricNote}</div></div> : null}
                  <SecLoanEvidence row={row} />
                </td>
                <td data-label="Source">
                  {row.source.url ? <a href={row.source.url} target="_blank" rel="noreferrer">SEC filing</a> : 'Stored CMBS record'}
                  <div className="small muted">{row.source.document ?? 'Filing reference unknown'}</div>
                  <div className="small">Reporting period: {row.source.period ?? 'Unknown'}</div>
                  <div className="small muted">Retrieved: {row.source.retrievedAt ?? 'Unknown'}</div>
                </td>
                <td data-label="Unresolved" className="small">{presentation.unresolvedText??row.unknowns.join(' · ')}</td>
              </tr>;})}</tbody>
            </table>
          </div>
        </section>}
      <MaricopaSection assessor={assessor} />
      <MaricopaSalesSection evidence={salesEvidence}/>
      <RecordedDebtSection debt={recordedDebt} />
      <MaricopaSection assessor={pinalAssessor} countyName="Pinal" />
      <RecordedDebtSection debt={pinalRecordedDebt} countyName="Pinal" />
    </div>
  </>;
}
