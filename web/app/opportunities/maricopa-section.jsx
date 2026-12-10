import { Note } from '../ui.jsx';

const descriptions = {
  'conflicting-duplicate':'Conflicting records for the same APN',
  'parcel-split-or-retired':'Split or retired parcel',
  'related-apns-unresolved':'Related APNs are unresolved',
  'parcel-state-unknown':'Parcel state not confirmed',
  'class-unmapped':'Class not mapped to an approved sector',
  'units-unknown':'Multifamily unit count unknown',
};
export default function MaricopaSection({ assessor, countyName='Maricopa' }) {
  const headingId=countyName==='Pinal'?'h-pinal':'h-maricopa';
  if(!assessor?.sourcePresent) return <section className="sec" aria-labelledby={headingId}>
    <h2 id={headingId}>{countyName} assessor pilot</h2>
    <p className="muted">No approved assessor file imported. Automated source access is not enabled.</p>
  </section>;
  const rows=assessor.rows.filter((r)=>r.status!=='out-of-scope');
  return <section className="sec" aria-labelledby={headingId}>
    <h2 id={headingId}>{countyName} assessor pilot</h2>
    <Note tone="info">Offline pilot sample only — receipt matches the imported file, but it has not been independently reconciled against a live county source. These are parcel research leads or unresolved records, not verified assets, loans, or acquisition opportunities.</Note>
    <p className="small">As of {assessor.asOf} · <a href={assessor.source.url} target="_blank" rel="noreferrer">County assessor data</a> · class map reviewed {assessor.reconciliation.classMapReviewedOn} · live verification pending</p>
    <p className="small muted">{assessor.counts.read} input rows · {assessor.counts.distinct} distinct APNs · {assessor.counts.duplicate} repeated rows · {assessor.counts.leads} research leads · {assessor.counts.review} unresolved · {assessor.counts.outOfScope} outside scope</p>
    {!rows.length ? <p className="muted">No research leads or unresolved parcels in this file.</p> : <div className="scroll">
      <table className="plain loans"><thead><tr><th>Parcel (APN)</th><th>Assessor class</th><th>Sector</th><th>Status</th></tr></thead>
        <tbody>{rows.map((r)=><tr key={r.id}><td data-label="Parcel (APN)">{r.apn}</td>
          <td data-label="Assessor class">{r.classCodes.join(', ')||'Unknown'}</td>
          <td data-label="Sector">{r.sector??'Unknown'}{r.units!==null&&<div className="small muted">{r.units} reported units</div>}</td>
          <td data-label="Status">{r.status==='research-lead'?'Research lead — no verified debt route':'Needs review'}
            <div className="small muted">{r.reasons.map((x)=>descriptions[x]??'Unresolved parcel evidence').join(' · ')}</div></td></tr>)}</tbody>
      </table></div>}
  </section>;
}
