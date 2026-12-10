import { Note } from '../ui.jsx';
const usd=x=>x===null?'Unknown':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(x);
const flag=x=>x===null?'Unknown':x?'Yes':'No';
export default function MaricopaSalesSection({evidence}){
 return <section className="sec" aria-labelledby="maricopa-sales-title">
  <h2 id="maricopa-sales-title">Maricopa sale affidavit evidence</h2>
  {!evidence?.sourcePresent?<p className="muted">No separately authorized sales-affidavit sample available.</p>:evidence.stale?<p className="muted">Sale evidence is stale or no longer matches the approved parcel sample.</p>:<>
   <Note tone="info">Offline deed-level sample only. Consideration is reported, not a verified arm’s-length comparable, valuation, debt balance or distress signal. A multi-parcel deed is counted once and its price is never allocated to individual parcels.</Note>
   <p className="small">As of {evidence.asOf} · <a href={evidence.source.url} target="_blank" rel="noreferrer">Official affidavit layout</a> · {evidence.sales.length} distinct eligible-linked deeds</p>
   {!evidence.sales.length?<p className="muted">No exact eligible parcel matches in this sample.</p>:<div className="scroll"><table className="plain loans">
    <thead><tr><th>Eligible linked parcels</th><th>Reported sale / deed date</th><th>Deed consideration</th><th>Single-property reported price</th><th>Unresolved flags</th></tr></thead>
    <tbody>{evidence.sales.map(s=><tr key={s.id}>
     <td>{s.propertyIds.map(id=>id.split(':').at(-1)).join(', ')}<div className="small muted">Deed {s.deedReference} · {s.reportedParcelCount??'Unknown'} reported parcels</div></td>
     <td>{s.saleMonth??'Unknown'} / {s.recordedOn??'Unknown'}</td>
     <td>{usd(s.reportedConsiderationUsd)}</td><td>{usd(s.propertyReportedPriceUsd)}</td>
     <td>{s.conflicted?'Conflict — review required · ':''}Partial {flag(s.flags.partial)} · Multi {flag(s.flags.multi)} · Related {flag(s.flags.related)} · Personal property {flag(s.flags.personal)}<div className="small muted">Arm’s-length unverified · assessor code {s.assessorCode??'Unknown'} · deed status {s.deedStatus??'Unknown'} / type {s.deedType??'Unknown'}</div></td>
    </tr>)}</tbody></table></div>}
  </>}
 </section>;
}
