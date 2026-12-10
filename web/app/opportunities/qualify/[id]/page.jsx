import { requirePrincipal } from '../../../../lib/session.mjs';
import { qualificationData } from '../../../../lib/opportunity-qualification.mjs';
import { ContextOnlyBanner, NotAuthorized, PageHead, Problem, Note } from '../../../ui.jsx';
import { reviewAction } from './actions.js';

export const metadata={title:'Opportunity qualification · Valley Capital outbound'};
const reasons={
  'rubric-unapproved':'Independent collateral rubric approval is missing.',
  'filing-evidence-incomplete':'The stored filing, retrieval date or report period is unverified.',
  'filing-evidence-stale':'The original SEC report period is too old; a recent re-download cannot refresh the reported facts.',
  'collateral-scope-unresolved':'Not all collateral is in the approved property sectors and metros.',
  'collateral-location-unresolved':'Location needs a documented positive review.',
  'collateral-property-unresolved':'Property characteristics need a documented positive review.',
  'collateral-liquidity-unresolved':'Market liquidity needs documented commercial evidence.',
  'collateral-economics-unresolved':'Acquisition economics need documented positive evidence.',
  'loan-review-missing':'Review the filing and attest the loan facts.',
  'loan-size-unresolved-or-outside-buybox':'Outstanding balance is unknown or outside the loan-size buy box.',
  'loan-status-unresolved-or-outside-buybox':'Reported status does not establish a non-performing or sub-performing loan.',
  'reo-requires-property-review':'REO property evidence needs a separate property-disposition review.',
  'current-first-lien-not-documented':'Current first-lien position needs dated documentation.',
  'institutional-route-unverified':'A unique existing special-servicer account and current asset-level authority evidence are required.',
  'linked-deal-conflicting-loan-evidence':'Current linked-deal evidence conflicts with these loan facts.',
  'review-basis-changed':'The reviewed source, rubric, existing deal or institution identity changed. Re-review.',
  'review-expired-or-undated':'Set the review validity end date or renew an expired review.',
  'review-validity-too-long':'Shorten the selected review validity to the filing-age and review-duration limits.',
  'institutional-route-guard-blocked':'Existing suppression, conversation or outreach guard blocks routing.',
  'explicit-new-review-required':'Submit a new explicit review of the current evidence.',
};
function Proof({prefix,allowed,proof,kinds}) {
 return <div className="form-grid">
  <label>Evidence source<select name={prefix+'.sourceKind'} defaultValue={proof.sourceKind??''}>
    <option value="">Unknown</option>{allowed.map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select></label>
  <label>Private document reference<input name={prefix+'.documentRef'} pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,119}" maxLength={120} defaultValue={proof.documentRef??''} placeholder="DOC-123"/></label>
  <label>Evidence as-of date<input type="date" name={prefix+'.asOf'} defaultValue={proof.asOf??''}/></label>
 </div>;
}
export default async function QualifyPage({params}) {
 const {id}=await params;
 const result=await qualificationData(await requirePrincipal(),id);
 if(result.kind==='denied')return <NotAuthorized email={result.email}/>;
 if(result.kind!=='ok')return <><ContextOnlyBanner/><Problem text={result.text}/></>;
 const d=result.d,input=d.input;
 return <>
  <ContextOnlyBanner/>
  <PageHead icon="dollar" tone="t-sale" eyebrow="Market / Opportunities" title="Review qualification"
    lede="A documented principal decision; never a send approval or a loan-purchase commitment."/>
  <div className="page">
   <p><a href="/opportunities">Back to research leads</a> · <a href={`/opportunities?review=${id}`}>Review collateral evidence</a></p>
   <section className="sec panel">
    <h2>{d.decision.status==='qualified'?'Qualified opportunity':'Research lead — unresolved'}</h2>
    {d.latestReview&&<p className="small muted">Last review: {d.latestReview.reviewedAt} · Revision {d.latestReview.revision}</p>}
    {d.decision.reasons.map(r=><p key={r} className="small">{reasons[r]??'Evidence remains unresolved.'}</p>)}
    {d.decision.accountId&&<p><a className="btn primary" href={`/accounts/${encodeURIComponent(d.decision.accountId)}`}>Open existing institution account</a></p>}
    <Note tone="info">This does not create an account, schedule a message or send anything. Existing research pilot, suppression, guard and approved-claims controls remain required. References stay in private review storage; do not enter borrower names, contact details or addresses.</Note>
   </section>
   <form action={reviewAction}>
    <input type="hidden" name="id" value={id}/><input type="hidden" name="reviewToken" value={d.reviewToken}/>
    <section className="sec panel">
     <h2>Independent collateral fit</h2>
     <p>{d.rubric.approved?`Rubric version ${d.rubric.version}, approved ${d.rubric.approvedOn}.`:'Rubric not approved; any submitted decision remains a research lead.'}</p>
     {d.rubric.criteria.map(c=><fieldset key={c.id}>
      <legend>{c.label}</legend><p>{c.guidance}</p>
      <label>Principal assessment<select name={c.id+'.decision'} defaultValue={input.criteria[c.id].decision}><option value="unknown">Unknown</option><option value="fit">Fits</option><option value="not-fit">Does not fit</option></select></label>
      <Proof prefix={c.id} allowed={d.fields.criteria[c.id]} kinds={d.kinds} proof={input.criteria[c.id]}/>
     </fieldset>)}
    </section>
    <section className="sec panel">
     <h2>Documented loan fit</h2>
     <p>Reported balance: {d.decision.loanFit.balanceUsd==null?'Unknown':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(d.decision.loanFit.balanceUsd)} · Status: {d.decision.loanFit.status??'Unknown'} · As of {d.decision.loanFit.reportedAsOf??'Unknown'}</p>
     {d.source.url&&<p><a href={d.source.url} target="_blank" rel="noreferrer">Open stored filing</a></p>}
     <label><input type="checkbox" name="loanReviewed" value="yes" defaultChecked={input.loanReviewed}/> I checked the original filing and confirm the reported outstanding balance and payment status are relevant for this review. This is not a guarantee of current performance.</label>
     <fieldset><legend>Current lien priority</legend>
      <p>An origination lien, mere mortgage record or unverified estimate is not proof of current first priority.</p>
      <label>Documented lien position<select name="lien.position" defaultValue={input.lien.position??''}><option value="">Unknown</option><option value="first">Current first lien</option><option value="second">Second lien</option><option value="other">Other</option></select></label>
      <Proof prefix="lien" allowed={d.fields.lien} kinds={d.kinds} proof={input.lien}/>
     </fieldset>
    </section>
    <section className="sec panel">
     <h2>Verified institutional route</h2>
     <p>Select only an existing matched special-servicer account. A trust-level name or original lender is not enough: the dated document must explicitly verify authority for this loan. If no uniquely matching account exists, continue research separately.</p>
     <label>Existing special-servicer account<select name="route.accountId" defaultValue={input.route.accountId??''}><option value="">Unknown</option>{d.accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
     <Proof prefix="route" allowed={d.fields.route} kinds={d.kinds} proof={input.route}/>
     <p>Qualification can last at most {d.validityLimits.maxReviewDays} days from review and {d.validityLimits.maxFilingAgeDays} days from the underlying report period. Latest permissible validity date: {d.validityLimits.latestAllowed??'Unavailable'}.</p>
     <label>Review valid through (principal-selected date)<input type="date" name="validThrough" max={d.validityLimits.latestAllowed??undefined} defaultValue={input.validThrough??''}/></label>
    </section>
    <Note tone="info">By saving, I attest that each positive assessment and dated evidence reference is one I independently reviewed and that the route documentation identifies the existing account and its current asset-specific authority. Unknowns stay unresolved.</Note>
    <button type="submit" className="btn primary">Save principal review</button>
   </form>
  </div>
 </>;
}
