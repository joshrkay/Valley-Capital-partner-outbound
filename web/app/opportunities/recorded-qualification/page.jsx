import {requirePrincipal} from '../../../lib/session.mjs';
import {recordedQualificationData} from '../../../lib/opportunity-recorded-qualification.mjs';
import {ContextOnlyBanner,NotAuthorized,PageHead,Problem,Note} from '../../ui.jsx';
import {reviewAction} from './actions.js';
export const metadata={title:'Recorded opportunity review · Valley Capital'};
export default async function Page({searchParams}){
  const params=await searchParams, data=await recordedQualificationData(await requirePrincipal(),typeof params?.id==='string'?params.id:null);
  if(data.kind==='denied')return <NotAuthorized email={data.email}/>;
  if(data.kind==='error')return <Problem text={data.text}/>;
  const rows=Array.isArray(data.d)?data.d:[data.d];
  return <><ContextOnlyBanner/><PageHead icon="dollar" tone="t-sale" eyebrow="Market / Opportunities" title="Bank debt &amp; REO review" lede="Private principal evidence reconciliation"/>
    <div className="page">
    <p><a href="/opportunities">Back to opportunities</a></p>
    <Note tone="info">A recorded beneficiary is not a verified current debt owner. REO needs a distinct approved property rubric and current owner/seller proof; no loan facts are inferred. No account creation or send.</Note>
    {!rows.length&&<p>No authorized recorded chains available for review.</p>}
    {rows.map(r=><section key={r.id} className="sec"><h2>{r.type==='bank-loan'?'Bank-held debt':'REO property'} · {r.id}</h2>
      <p>{r.decision.status==='qualified'?'Qualified — existing route only':'Research lead'}</p>
      {r.decision.reasons.length>0&&<ul>{r.decision.reasons.map(reason=><li key={reason}>{reason.replaceAll('-',' ')}</li>)}</ul>}
      {r.decision.accountId&&<p><a href={'/accounts/'+r.decision.accountId}>Existing institution account</a></p>}
      {Array.isArray(data.d)?<a href={'/opportunities/recorded-qualification?id='+r.id}>Review private evidence</a>:<form action={reviewAction}>
        <input type="hidden" name="id" value={r.id}/><input type="hidden" name="reviewToken" value={r.reviewToken}/>
        <p>Enter structured evidence: exact instrument reference, all verified property references, independent verifier and date, conflict-free confirmation, two matching dated authoritative document references/rights approvals per fact, collateral criteria, existing account and expiry. Do not enter names of borrowers or raw documents.</p>
        <label htmlFor="review-input">Review evidence JSON</label>
        <textarea id="review-input" name="input" rows={24} cols={80} defaultValue={JSON.stringify(r.input,null,2)}/>
        <p><button type="submit">Save principal evidence review</button></p>
      </form>}
    </section>)}
    </div>
  </>;
}
