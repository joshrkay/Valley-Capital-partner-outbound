import { Note } from '../ui.jsx';

const words={
  'recorded-evidence':'Recorded beneficiary evidence (not verified current holder)',
  'needs-review':'Needs principal review — route unresolved',
  'released':'Full release recorded',
  'foreclosed-recorded':'Trustee deed recorded',
};
const usd=n=>typeof n==='number'?'$'+n.toLocaleString('en-US'):'Unknown';
const match=m=>m?`${m.key}, ${m.role}, recorded ${m.recordedOn} (${m.documentNumber})`:'Unknown';
export default function RecordedDebtSection({ debt, countyName='Maricopa' }) {
  const headingId=countyName==='Pinal'?'h-pinal-recorded-debt':'h-recorded-debt';
  if(!debt?.sourcePresent)return <section className="sec" aria-labelledby={headingId}>
    <h2 id={headingId}>{countyName} recorded debt pilot</h2><p className="muted">No approved recorder file imported. No live recorder source enabled.</p>
  </section>;
  if(debt.stale)return <section className="sec" aria-labelledby={headingId}>
    <h2 id={headingId}>{countyName} recorded debt pilot</h2><Note tone="info">Assessor evidence changed. Prior recorded debt routes are withheld until the principal reconciles a new file.</Note>
  </section>;
  return <section className="sec" aria-labelledby={headingId}>
    <h2 id={headingId}>{countyName} recorded debt pilot</h2>
    <p><a href="/opportunities/recorded-qualification">Review bank-held debt and REO evidence</a></p>
    <Note tone="info">Approved offline receipt only. The recorded beneficiary and assignment evidence names a matched institution as of a recorded date, not the current debt holder. First-lien priority, outstanding balance and current payment status remain unknown. Live reconciliation pending.</Note>
    <p className="small">File as of {debt.asOf} · <a href={debt.source.url} target="_blank" rel="noreferrer">County recorder</a> · {debt.chains.length} deed chain(s) · {debt.unlinked.length} unlinked document(s)</p>
    {!debt.chains.length?<p className="muted">No exact deed/parcel chains in this receipt.</p>:debt.chains.map(c=><article className="sec" key={c.id}>
      <h3>Deed {c.rootDocumentNumber} · APN {c.apns.join(', ')}</h3>
      <p>{words[c.status]}</p>
      {c.reasons.length>0&&<p className="small muted">{c.reasons.join(' · ')}</p>}
      <dl>
        <dt>Original lender evidence</dt><dd>{match(c.originalLender)}</dd>
        <dt>Latest recorded beneficiary evidence</dt><dd>{match(c.recordedBeneficiary)}</dd>
        <dt>Original principal stated on deed</dt><dd>{usd(c.originalPrincipal?.value)}{c.originalPrincipal&&` (recorded ${c.originalPrincipal.recordedOn})`}</dd>
        <dt>Historic reported unpaid balance (not current)</dt><dd>{usd(c.reportedUnpaidBalance?.value)}{c.reportedUnpaidBalance&&` as of ${c.reportedUnpaidBalance.asOf}, document ${c.reportedUnpaidBalance.documentNumber}`}</dd>
        <dt>Current holder, current balance, first lien and current status</dt><dd>Unknown</dd>
      </dl>
      <div className="scroll"><table className="plain loans">
        <thead><tr><th>Recorded document</th><th>Deed reference</th><th>Recorded date</th><th>Stated roles and institution matches</th></tr></thead>
        <tbody>{c.documents.map(d=><tr key={d.documentNumber}>
          <td>{d.documentNumber} · {d.documentType}</td><td>{d.rootRef??'—'}</td><td>{d.recordedOn??'Unresolved'}</td>
          <td>{d.roles.length?d.roles.map((r,i)=><div key={i}>{r.role}: {r.key??r.match}</div>):'Unknown or not retained'}</td>
        </tr>)}</tbody>
      </table></div>
    </article>)}
    {debt.unlinked.length>0&&<p className="small muted">Unlinked references needing review (not merged by APN alone): {debt.unlinked.map(r=>r.documentNumber).join(', ')}</p>}
  </section>;
}
