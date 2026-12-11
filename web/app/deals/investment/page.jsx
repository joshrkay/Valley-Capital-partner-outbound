import { requirePrincipal } from '../../../lib/session.mjs';
import { ContextOnlyBanner,NotAuthorized,PageHead,Note } from '../../ui.jsx';
import InvestmentForm from './investment-form.jsx';
export const metadata={title:'Investment analysis · Valley Capital outbound'};
export default async function InvestmentPage(){
 const ctx=await requirePrincipal();
 if(ctx.denied)return <NotAuthorized email={ctx.email}/>;
 return <><ContextOnlyBanner/><PageHead icon="dollar" tone="t-sale" eyebrow="Market" title="Investment analysis" lede="Compare hypothetical note recovery economics at a common hurdle, then see which currently verified institutional relationships warrant principal research."/><div className="page"><Note tone="info">No quoted price, calibrated probability, bid advice or permission to contact anyone. Private scenario inputs are not saved. Only currently qualified, non-provisional, exact single-collateral CMBS or single-parcel recorded bank loans may enter the institutional comparison.</Note><InvestmentForm today={new Date().toISOString().slice(0,10)}/></div></>;
}
